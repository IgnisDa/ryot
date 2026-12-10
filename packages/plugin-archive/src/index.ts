import { commonMessageKeyIssues } from "@ryot-io/contract/modules/plugins/common-messages";
import { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import {
	pluginManifestCompatibility,
	upgradePluginManifest,
} from "@ryot-io/contract/modules/plugins/manifest-upgrade";
import { PluginProviderOperation } from "@ryot-io/contract/modules/plugins/provider-inputs";
import { strictStruct } from "@ryot-io/contract/schema/utils";
import { CompiledCatalog, decodeCompiledCatalog } from "@ryot-io/i18n/catalog";
import { LocaleTag, SOURCE_LOCALE } from "@ryot-io/i18n/locale";
import {
	clientArtifactFileFields,
	clientArtifactMetadata,
	clientDeclarationHash,
	isPluginClientArtifactContentType,
	isPluginSourceFile,
	PluginClientArtifact,
	type PluginClientArtifact as PluginClientArtifactType,
	PluginClientArtifactMetadata,
} from "@ryot-io/plugin-client-contract";
import { bytesEqual, utf8ByteLength } from "@ryot-io/ts-utils/bytes";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { decodeExecutableText, encodeExecutableText } from "@ryot-io/ts-utils/executable-text";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { canonicalRelativePosixPathIssue } from "@ryot-io/ts-utils/path";
import { Effect, Result, Schema, Stream } from "effect";
import { Unzip, UnzipInflate, UnzipPassThrough, Zip, ZipDeflate } from "fflate";

export const PLUGIN_ARCHIVE_LIMITS = {
	maxPathBytes: 256,
	maxEntryCount: 1024,
	maxMessageCatalogs: 32,
	maxCompiledClientFiles: 128,
	maxManifestBytes: 4 * 1024 * 1024,
	maxMessageCatalogBytes: 1024 * 1024,
	maxCompressedBytes: 32 * 1024 * 1024,
	maxCompiledClientBytes: 8 * 1024 * 1024,
	maxMessageCatalogsBytes: 8 * 1024 * 1024,
	maxCompiledBackendBytes: 32 * 1024 * 1024,
	maxCompiledClientMetadataBytes: 256 * 1024,
	maxCompiledBackendMetadataBytes: 256 * 1024,
	maxCompiledBackendJavascriptBytes: 1024 * 1024,
	maxTotalUncompressedBytes:
		16 * 1024 * 1024 + 8 * 1024 * 1024 + 32 * 1024 * 1024 + 8 * 1024 * 1024 + 512 * 1024,
} as const;

export const PluginArchiveErrorReason = Schema.Literals([
	"compressed-bytes-exceeded",
	"compiled-client-bytes-exceeded",
	"compiled-client-file-count-exceeded",
	"compiled-client-invalid",
	"compiled-client-metadata-bytes-exceeded",
	"compiled-script-bytes-exceeded",
	"compiled-script-invalid",
	"compiled-script-metadata-bytes-exceeded",
	"directory-entry",
	"duplicate-entry",
	"duplicate-manifest",
	"encrypted-entry",
	"entry-count-exceeded",
	"manifest-bytes-exceeded",
	"manifest-invalid",
	"malformed-zip",
	"messages-bytes-exceeded",
	"messages-count-exceeded",
	"messages-invalid",
	"missing-manifest",
	"path-bytes-exceeded",
	"path-non-utf8",
	"path-noncanonical",
	"rebuild-required",
	"total-uncompressed-bytes-exceeded",
	"unexpected-entry",
	"unsupported-compression",
]);

export type PluginArchiveErrorReason = typeof PluginArchiveErrorReason.Type;

/** Compiled message catalogs keyed by canonical locale; the source locale is required. */
export type PluginArchiveCatalogs = Readonly<Record<string, CompiledCatalog>>;

export type PluginArchiveCompiledScript = {
	readonly entry: string;
	readonly javascript: string;
	readonly operation?: PluginProviderOperation;
};

export type PluginArchiveInput = Omit<
	PluginArchivePackage,
	"compiledScripts" | "recordedManifest"
> & { readonly compiledScripts?: ReadonlyArray<PluginArchiveCompiledScript> };

export type PluginArchivePackage = {
	readonly manifest: PluginManifest;
	/** The manifest as the archive stores it, before the upgrade step: what servers persist and hash. */
	readonly recordedManifest: unknown;
	readonly catalogs: PluginArchiveCatalogs;
	readonly compiledClient?: PluginClientArtifactType;
	readonly compiledScripts: ReadonlyArray<PluginArchiveCompiledScript>;
};

export class PluginArchiveError extends Schema.TaggedError<
	PluginArchiveError,
	{ readonly brand: unique symbol }
>()("PluginArchiveError", { reason: PluginArchiveErrorReason }) {}

/** An archive built by a newer Ryot release than the one reading it; `release` is the one it needs. */
export class PluginArchiveRyotUpgradeRequired extends Schema.TaggedError<
	PluginArchiveRyotUpgradeRequired,
	{ readonly brand: unique symbol }
>()("PluginArchiveRyotUpgradeRequired", { release: Schema.String }) {}

const compiledBackendMetadataPath = "compiled-backend/metadata.json";
const compiledBackendFilePrefix = "compiled-backend/files/";
const compiledClientMetadataPath = "compiled-client/metadata.json";
const compiledClientFilePrefix = "compiled-client/files/";
const messagesPrefix = "messages/";
const messagesSuffix = ".json";

const PluginArchiveCompiledScriptMetadataEntry = strictStruct({
	hash: Schema.String,
	entry: Schema.String,
	operation: Schema.optionalKey(PluginProviderOperation),
});

const PluginArchiveCompiledScriptsMetadata = strictStruct({
	scripts: Schema.Array(PluginArchiveCompiledScriptMetadataEntry),
});

const PluginClientArtifactArchiveFileMetadata = strictStruct(clientArtifactFileFields);

const PluginClientArtifactArchiveMetadata = strictStruct({
	...PluginClientArtifactMetadata.fields,
	files: Schema.Array(PluginClientArtifactArchiveFileMetadata),
});

const DETERMINISTIC_MTIME = new Date(1980, 0, 1, 0, 0, 0, 0);
const decoder = new TextDecoder("utf-8", { fatal: true });
const encoder = new TextEncoder();

const failure = (reason: PluginArchiveErrorReason) => new PluginArchiveError({ reason });

const decodeOrFail = <A, I>(
	schema: Schema.Codec<A, I>,
	input: unknown,
	reason: PluginArchiveErrorReason,
) => {
	const decoded = Schema.decodeUnknownResult(schema)(input);
	if (Result.isFailure(decoded)) {
		throw failure(reason);
	}
	return decoded.success;
};

const normalizeError = (error: unknown) =>
	error instanceof PluginArchiveError || error instanceof PluginArchiveRyotUpgradeRequired
		? error
		: failure("malformed-zip");

const ManifestJson = Schema.fromJsonString(Schema.Unknown);

/** Reads an archive's manifest after checking that Ryot `release` runs the release that built it. */
const readCompatibleManifest = (text: string, release: string) => {
	const input = decodeOrFail(ManifestJson, text, "manifest-invalid");
	const compatibility = pluginManifestCompatibility(input, release);
	if (compatibility.code === "ryot-upgrade-required") {
		throw new PluginArchiveRyotUpgradeRequired({ release: compatibility.release });
	}
	if (compatibility.code === "rebuild-required") {
		throw failure(compatibility.code);
	}
	const upgraded = upgradePluginManifest(input);
	if (Result.isFailure(upgraded)) {
		throw failure("manifest-invalid");
	}
	return { recorded: input, manifest: upgraded.success };
};

const validateCompressedBytes = (bytes: number) => {
	if (bytes > PLUGIN_ARCHIVE_LIMITS.maxCompressedBytes) {
		throw failure("compressed-bytes-exceeded");
	}
};

const validateEntryCount = (entries: number) => {
	if (entries > PLUGIN_ARCHIVE_LIMITS.maxEntryCount) {
		throw failure("entry-count-exceeded");
	}
};

const validatePathBytes = (bytes: number) => {
	if (bytes > PLUGIN_ARCHIVE_LIMITS.maxPathBytes) {
		throw failure("path-bytes-exceeded");
	}
};

const isCompiledClientFilePath = (path: string) => path.startsWith(compiledClientFilePrefix);
const isMessagesPath = (path: string) => path.startsWith(messagesPrefix);
const isLocaleTag = Schema.is(LocaleTag);

const messagesLocale = (path: string) => {
	const locale = path.slice(messagesPrefix.length, -messagesSuffix.length);
	if (!path.endsWith(messagesSuffix) || !isLocaleTag(locale)) {
		throw failure("messages-invalid");
	}
	return locale;
};

const invalidLocale = (locale: string) => `Plugin message catalog is invalid: ${locale}`;

/**
 * Decodes untrusted catalogs, failing on too many catalogs, a missing English catalog, a
 * non-canonical locale, or a catalog that does not decode, exceeds the catalog limits, or defines a
 * kernel common message key.
 */
export const decodePluginCatalogs = (
	catalogs: Readonly<Record<string, unknown>>,
): Result.Result<
	PluginArchiveCatalogs,
	{ readonly issues: ReadonlyArray<string>; readonly reason: PluginArchiveErrorReason }
> => {
	const locales = Object.keys(catalogs).sort(compareCodeUnits);
	if (locales.length > PLUGIN_ARCHIVE_LIMITS.maxMessageCatalogs) {
		const issues = ["Plugin has too many message catalogs"];
		return Result.fail({ issues, reason: "messages-count-exceeded" });
	}
	if (!locales.includes(SOURCE_LOCALE)) {
		const issues = [`Plugin message catalog is missing: ${SOURCE_LOCALE}`];
		return Result.fail({ issues, reason: "messages-invalid" });
	}
	const decoded: Record<string, CompiledCatalog> = {};
	for (const locale of locales) {
		const catalog = isLocaleTag(locale)
			? decodeCompiledCatalog(catalogs[locale], `messages/${locale}.json`)
			: Result.fail([invalidLocale(locale)]);
		const issues = Result.isFailure(catalog)
			? catalog.failure
			: commonMessageKeyIssues(catalog.success);
		if (Result.isFailure(catalog) || issues.length > 0) {
			return Result.fail({ issues, reason: "messages-invalid" });
		}
		decoded[locale] = catalog.success;
	}
	return Result.succeed(decoded);
};

const validateCatalogs = (catalogs: PluginArchiveCatalogs) => {
	const decoded = decodePluginCatalogs(catalogs);
	if (Result.isFailure(decoded)) {
		throw failure(decoded.failure.reason);
	}
	return Object.entries(decoded.success).map(
		([locale, catalog]) =>
			[
				`${messagesPrefix}${locale}${messagesSuffix}`,
				encoder.encode(`${stableStringify(catalog)}\n`),
			] as const,
	);
};
const isCompiledBackendFilePath = (path: string) => path.startsWith(compiledBackendFilePrefix);

const validateCompiledScriptEntry = (entry: string) => {
	if (canonicalRelativePosixPathIssue(entry) !== null) {
		throw failure("path-noncanonical");
	}
	if (
		(!entry.startsWith("backend/") && !entry.startsWith("shared/")) ||
		!isPluginSourceFile(entry) ||
		!entry.endsWith(".sandbox.ts")
	) {
		throw failure("compiled-script-invalid");
	}
	const entryBytes = encoder.encode(entry);
	if (decoder.decode(entryBytes) !== entry) {
		throw failure("path-non-utf8");
	}
	validatePathBytes(entryBytes.byteLength);
};

const encodeCompiledScriptText = (text: string) => {
	try {
		return encodeExecutableText(text);
	} catch {
		throw failure("compiled-script-invalid");
	}
};

export const compiledScriptKey = (entry: string, operation: undefined | PluginProviderOperation) =>
	operation === undefined ? entry : `${entry}#${operation}`;

const expectedCompiledScriptKeys = (manifest: PluginArchivePackage["manifest"]) => {
	const entries = new Set<string>();
	const keys = new Set<string>();
	for (const script of manifest.scripts) {
		validateCompiledScriptEntry(script.entry);
		if (entries.has(script.entry)) {
			throw failure("compiled-script-invalid");
		}
		entries.add(script.entry);
		for (const operation of script.kind === "provider" ? script.providerOperations : [undefined]) {
			keys.add(compiledScriptKey(script.entry, operation));
		}
	}
	return keys;
};

const validateCompiledScripts = (
	manifest: PluginArchivePackage["manifest"],
	compiledScripts: ReadonlyArray<PluginArchiveCompiledScript>,
) => {
	const expectedKeys = expectedCompiledScriptKeys(manifest);
	const compiledKeys = new Set<string>();
	const compiledFiles = new Map<string, Uint8Array>();
	const scripts: Array<typeof PluginArchiveCompiledScriptMetadataEntry.Type> = [];
	const sortedScripts = compiledScripts
		.slice()
		.sort((left, right) =>
			compareCodeUnits(
				compiledScriptKey(left.entry, left.operation),
				compiledScriptKey(right.entry, right.operation),
			),
		);
	for (const { entry, operation, javascript } of sortedScripts) {
		validateCompiledScriptEntry(entry);
		const key = compiledScriptKey(entry, operation);
		if (!expectedKeys.has(key) || compiledKeys.has(key)) {
			throw failure("compiled-script-invalid");
		}
		compiledKeys.add(key);

		const javascriptBytes = encodeCompiledScriptText(javascript);
		if (javascriptBytes.byteLength > PLUGIN_ARCHIVE_LIMITS.maxCompiledBackendJavascriptBytes) {
			throw failure("compiled-script-bytes-exceeded");
		}
		const metadata = {
			entry,
			hash: sha256Hex(javascriptBytes),
			...(operation === undefined ? {} : { operation }),
		};
		const priorBytes = compiledFiles.get(metadata.hash);
		if (priorBytes !== undefined && !bytesEqual(priorBytes, javascriptBytes)) {
			throw failure("compiled-script-invalid");
		}
		compiledFiles.set(metadata.hash, javascriptBytes);
		scripts.push(metadata);
	}
	if (compiledKeys.size !== expectedKeys.size) {
		throw failure("compiled-script-invalid");
	}
	let totalCompiledBytes = 0;
	for (const bytes of compiledFiles.values()) {
		totalCompiledBytes += bytes.byteLength;
		if (totalCompiledBytes > PLUGIN_ARCHIVE_LIMITS.maxCompiledBackendBytes) {
			throw failure("compiled-script-bytes-exceeded");
		}
	}
	return { scripts, compiledFiles };
};

const validateCompiledClientFile = (name: string, contentType: string) => {
	if (canonicalRelativePosixPathIssue(name) !== null) {
		throw failure("path-noncanonical");
	}
	if (decoder.decode(encoder.encode(name)) !== name) {
		throw failure("path-non-utf8");
	}
	if (!isPluginClientArtifactContentType(contentType)) {
		throw failure("compiled-client-invalid");
	}
	const archivePath = `${compiledClientFilePrefix}${name}`;
	validatePathBytes(utf8ByteLength(archivePath));
	if (canonicalRelativePosixPathIssue(archivePath) !== null) {
		throw failure("compiled-client-invalid");
	}
	return archivePath;
};

const validateCompiledClientJavascript = (contentType: string, contents: Uint8Array) => {
	if (!contentType.startsWith("text/javascript")) {
		return;
	}
	try {
		decodeExecutableText(contents);
	} catch {
		throw failure("compiled-client-invalid");
	}
};

const validateCompiledClientArtifact = (
	value: PluginClientArtifactType,
	manifest: PluginManifest,
) => {
	const artifact = decodeOrFail(PluginClientArtifact, value, "compiled-client-invalid");
	if (artifact.files.length > PLUGIN_ARCHIVE_LIMITS.maxCompiledClientFiles) {
		throw failure("compiled-client-file-count-exceeded");
	}
	let artifactBytes = 0;
	for (const file of artifact.files) {
		validateCompiledClientFile(file.name, file.contentType);
		validateCompiledClientJavascript(file.contentType, file.contents);
		artifactBytes += file.contents.byteLength;
		if (artifactBytes > PLUGIN_ARCHIVE_LIMITS.maxCompiledClientBytes) {
			throw failure("compiled-client-bytes-exceeded");
		}
	}
	if (
		manifest.client === undefined ||
		artifact.clientDeclarationHash !== clientDeclarationHash(manifest.client) ||
		artifact.packageId !== manifest.metadata.packageId ||
		artifact.hash !==
			clientArtifactMetadata(manifest.metadata.packageId, artifact.files, artifact).hash
	) {
		throw failure("compiled-client-invalid");
	}
	return artifact;
};

const validateEntryBytes = (path: string, entryBytes: number, totalBytes: number) => {
	let entryLimit: number;
	let entryLimitReason: PluginArchiveErrorReason;
	if (path === "manifest.json") {
		entryLimit = PLUGIN_ARCHIVE_LIMITS.maxManifestBytes;
		entryLimitReason = "manifest-bytes-exceeded";
	} else if (path === compiledBackendMetadataPath) {
		entryLimit = PLUGIN_ARCHIVE_LIMITS.maxCompiledBackendMetadataBytes;
		entryLimitReason = "compiled-script-metadata-bytes-exceeded";
	} else if (isCompiledBackendFilePath(path)) {
		entryLimit = PLUGIN_ARCHIVE_LIMITS.maxCompiledBackendJavascriptBytes;
		entryLimitReason = "compiled-script-bytes-exceeded";
	} else if (path === compiledClientMetadataPath) {
		entryLimit = PLUGIN_ARCHIVE_LIMITS.maxCompiledClientMetadataBytes;
		entryLimitReason = "compiled-client-metadata-bytes-exceeded";
	} else if (isCompiledClientFilePath(path)) {
		entryLimit = PLUGIN_ARCHIVE_LIMITS.maxCompiledClientBytes;
		entryLimitReason = "compiled-client-bytes-exceeded";
	} else if (isMessagesPath(path)) {
		entryLimit = PLUGIN_ARCHIVE_LIMITS.maxMessageCatalogBytes;
		entryLimitReason = "messages-bytes-exceeded";
	} else {
		entryLimit = PLUGIN_ARCHIVE_LIMITS.maxTotalUncompressedBytes;
		entryLimitReason = "total-uncompressed-bytes-exceeded";
	}
	if (entryBytes > entryLimit) {
		throw failure(entryLimitReason);
	}
	if (totalBytes > PLUGIN_ARCHIVE_LIMITS.maxTotalUncompressedBytes) {
		throw failure("total-uncompressed-bytes-exceeded");
	}
};

class ArchivePathValidator {
	#entryCount = 0;
	#manifestCount = 0;
	#messageCatalogCount = 0;
	#compiledClientFileCount = 0;
	readonly #paths = new Set<string>();

	finish() {
		if (this.#manifestCount === 0) {
			throw failure("missing-manifest");
		}
		return this.#paths;
	}

	add(path: string, pathBytes: number) {
		this.#entryCount += 1;
		validateEntryCount(this.#entryCount);
		validatePathBytes(pathBytes);
		if (path.endsWith("/") || path.endsWith("\\")) {
			throw failure("directory-entry");
		}
		if (canonicalRelativePosixPathIssue(path) !== null) {
			throw failure("path-noncanonical");
		}
		if (
			path !== "manifest.json" &&
			path !== compiledBackendMetadataPath &&
			!isCompiledBackendFilePath(path) &&
			path !== compiledClientMetadataPath &&
			!isCompiledClientFilePath(path) &&
			!isMessagesPath(path)
		) {
			throw failure("unexpected-entry");
		}
		if (isMessagesPath(path)) {
			messagesLocale(path);
			this.#messageCatalogCount += 1;
			if (this.#messageCatalogCount > PLUGIN_ARCHIVE_LIMITS.maxMessageCatalogs) {
				throw failure("messages-count-exceeded");
			}
		}
		if (isCompiledClientFilePath(path)) {
			if (path.length === compiledClientFilePrefix.length) {
				throw failure("compiled-client-invalid");
			}
			this.#compiledClientFileCount += 1;
			if (this.#compiledClientFileCount > PLUGIN_ARCHIVE_LIMITS.maxCompiledClientFiles) {
				throw failure("compiled-client-file-count-exceeded");
			}
		}
		if (isCompiledBackendFilePath(path)) {
			const name = path.slice(compiledBackendFilePrefix.length);
			if (!/^[a-f0-9]{64}\.js$/.test(name)) {
				throw failure("compiled-script-invalid");
			}
		}
		if (this.#paths.has(path)) {
			throw failure(path === "manifest.json" ? "duplicate-manifest" : "duplicate-entry");
		}
		this.#paths.add(path);
		if (path === "manifest.json") {
			this.#manifestCount += 1;
		}
	}
}

const concat = (chunks: ReadonlyArray<Uint8Array>, size?: number) => {
	const output = new Uint8Array(
		size ?? chunks.reduce((total, chunk) => total + chunk.byteLength, 0),
	);
	let offset = 0;
	for (const chunk of chunks) {
		output.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return output;
};

const createPluginArchive = (entries: ReadonlyArray<readonly [string, Uint8Array]>) => {
	const output: Uint8Array[] = [];
	let outputBytes = 0;
	const zip = new Zip((error, chunk) => {
		if (error !== null) {
			throw normalizeError(error);
		} else if (chunk.byteLength > 0) {
			outputBytes += chunk.byteLength;
			validateCompressedBytes(outputBytes);
			output.push(chunk.slice());
		}
	});
	for (const [path, bytes] of entries) {
		const file = new ZipDeflate(path, { level: 6 });
		file.mtime = DETERMINISTIC_MTIME;
		file.os = 0;
		zip.add(file);
		file.push(bytes, true);
	}
	zip.end();
	return concat(output, outputBytes);
};

const validateEntries = (entries: ReadonlyArray<readonly [string, Uint8Array]>) => {
	const paths = new ArchivePathValidator();
	let totalBytes = 0;
	let compiledBackendBytes = 0;
	let compiledClientBytes = 0;
	let messagesBytes = 0;
	for (const [path, bytes] of entries) {
		const encodedPath = encoder.encode(path);
		if (decoder.decode(encodedPath) !== path) {
			throw failure("path-non-utf8");
		}
		paths.add(path, encodedPath.byteLength);
		totalBytes += bytes.byteLength;
		validateEntryBytes(path, bytes.byteLength, totalBytes);
		if (isCompiledClientFilePath(path)) {
			compiledClientBytes += bytes.byteLength;
			if (compiledClientBytes > PLUGIN_ARCHIVE_LIMITS.maxCompiledClientBytes) {
				throw failure("compiled-client-bytes-exceeded");
			}
		}
		if (isCompiledBackendFilePath(path)) {
			compiledBackendBytes += bytes.byteLength;
			if (compiledBackendBytes > PLUGIN_ARCHIVE_LIMITS.maxCompiledBackendBytes) {
				throw failure("compiled-script-bytes-exceeded");
			}
		}
		if (isMessagesPath(path)) {
			messagesBytes += bytes.byteLength;
			if (messagesBytes > PLUGIN_ARCHIVE_LIMITS.maxMessageCatalogsBytes) {
				throw failure("messages-bytes-exceeded");
			}
		}
	}
	paths.finish();
};

type ExtractedEntry = { bytes: number; readonly chunks: Uint8Array[] };

const readUint16 = (view: DataView, offset: number) => view.getUint16(offset, true);
const readUint32 = (view: DataView, offset: number) => view.getUint32(offset, true);

const validateCentralDirectory = (bytes: Uint8Array) => {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let eocd = bytes.byteLength - 22;
	const earliest = Math.max(0, bytes.byteLength - 65_557);
	while (eocd >= earliest && readUint32(view, eocd) !== 0x06054b50) {
		eocd -= 1;
	}
	if (eocd < earliest || eocd + 22 + readUint16(view, eocd + 20) !== bytes.byteLength) {
		throw failure("malformed-zip");
	}
	const entryCount = readUint16(view, eocd + 10);
	validateEntryCount(entryCount);
	if (
		readUint16(view, eocd + 8) !== entryCount ||
		readUint16(view, eocd + 4) !== 0 ||
		readUint16(view, eocd + 6) !== 0
	) {
		throw failure("malformed-zip");
	}
	const centralSize = readUint32(view, eocd + 12);
	const centralOffset = readUint32(view, eocd + 16);
	if (centralOffset + centralSize !== eocd) {
		throw failure("malformed-zip");
	}
	const pathValidator = new ArchivePathValidator();
	let offset = centralOffset;
	for (let index = 0; index < entryCount; index += 1) {
		if (offset + 46 > eocd || readUint32(view, offset) !== 0x02014b50) {
			throw failure("malformed-zip");
		}
		const flags = readUint16(view, offset + 8);
		const compression = readUint16(view, offset + 10);
		const pathBytes = readUint16(view, offset + 28);
		const extraBytes = readUint16(view, offset + 30);
		const commentBytes = readUint16(view, offset + 32);
		const externalAttributes = readUint32(view, offset + 38);
		const localOffset = readUint32(view, offset + 42);
		const end = offset + 46 + pathBytes + extraBytes + commentBytes;
		if (
			end > eocd ||
			localOffset + 30 > centralOffset ||
			readUint32(view, localOffset) !== 0x04034b50
		) {
			throw failure("malformed-zip");
		}
		const localFlags = readUint16(view, localOffset + 6);
		const localCompression = readUint16(view, localOffset + 8);
		const localPathBytes = readUint16(view, localOffset + 26);
		const localExtraBytes = readUint16(view, localOffset + 28);
		const localPathOffset = localOffset + 30;
		validatePathBytes(localPathBytes);
		if (localPathOffset + localPathBytes + localExtraBytes > centralOffset) {
			throw failure("malformed-zip");
		}
		if ((flags & 1) !== 0 || (localFlags & 1) !== 0) {
			throw failure("encrypted-entry");
		}
		if (
			(compression !== 0 && compression !== 8) ||
			(localCompression !== 0 && localCompression !== 8)
		) {
			throw failure("unsupported-compression");
		}
		if (flags !== localFlags || compression !== localCompression) {
			throw failure("malformed-zip");
		}
		let path: string;
		let localPath: string;
		try {
			path = decoder.decode(bytes.subarray(offset + 46, offset + 46 + pathBytes));
			localPath = decoder.decode(bytes.subarray(localPathOffset, localPathOffset + localPathBytes));
		} catch {
			throw failure("path-non-utf8");
		}
		if (path !== localPath) {
			throw failure("malformed-zip");
		}
		const unixFileType = (externalAttributes >>> 16) & 0xf000;
		if ((externalAttributes & 0x10) !== 0 || unixFileType === 0x4000) {
			throw failure("directory-entry");
		}
		pathValidator.add(path, pathBytes);
		offset = end;
	}
	if (offset !== eocd) {
		throw failure("malformed-zip");
	}
	return pathValidator.finish();
};

class PluginArchiveReader {
	#entryCount = 0;
	#totalBytes = 0;
	#archiveBytes = 0;
	#messagesBytes = 0;
	#compiledClientBytes = 0;
	readonly #release: string;
	#compiledBackendBytes = 0;
	#compiledClientFileCount = 0;
	#unzipFailure: unknown = null;
	readonly #archive: Uint8Array[] = [];
	readonly #entries = new Map<string, ExtractedEntry>();
	#failure: null | PluginArchiveError | PluginArchiveRyotUpgradeRequired = null;
	readonly #unzip = new Unzip((file) => {
		this.#entryCount += 1;
		try {
			validateEntryCount(this.#entryCount);
		} catch (error) {
			this.#failure = normalizeError(error);
			return;
		}
		if (isCompiledClientFilePath(file.name)) {
			this.#compiledClientFileCount += 1;
			if (this.#compiledClientFileCount > PLUGIN_ARCHIVE_LIMITS.maxCompiledClientFiles) {
				this.#failure = failure("compiled-client-file-count-exceeded");
				return;
			}
		}
		const entry: ExtractedEntry = { bytes: 0, chunks: [] };
		this.#entries.set(file.name, entry);
		file.ondata = (error, data) => {
			if (this.#failure !== null) {
				return;
			}
			if (error !== null) {
				this.#unzipFailure = error;
				return;
			}
			entry.bytes += data.byteLength;
			this.#totalBytes += data.byteLength;
			if (isCompiledBackendFilePath(file.name)) {
				this.#compiledBackendBytes += data.byteLength;
				if (this.#compiledBackendBytes > PLUGIN_ARCHIVE_LIMITS.maxCompiledBackendBytes) {
					this.#failure = failure("compiled-script-bytes-exceeded");
					file.terminate();
					return;
				}
			}
			if (isCompiledClientFilePath(file.name)) {
				this.#compiledClientBytes += data.byteLength;
				if (this.#compiledClientBytes > PLUGIN_ARCHIVE_LIMITS.maxCompiledClientBytes) {
					this.#failure = failure("compiled-client-bytes-exceeded");
					file.terminate();
					return;
				}
			}
			if (isMessagesPath(file.name)) {
				this.#messagesBytes += data.byteLength;
				if (this.#messagesBytes > PLUGIN_ARCHIVE_LIMITS.maxMessageCatalogsBytes) {
					this.#failure = failure("messages-bytes-exceeded");
					file.terminate();
					return;
				}
			}
			try {
				validateEntryBytes(file.name, entry.bytes, this.#totalBytes);
			} catch (validationError) {
				this.#failure = normalizeError(validationError);
				file.terminate();
				return;
			}
			entry.chunks.push(data.slice());
		};
		file.start();
	});

	constructor(release: string) {
		this.#release = release;
		this.#unzip.register(UnzipPassThrough);
		this.#unzip.register(UnzipInflate);
	}

	push(chunk: Uint8Array, final: boolean) {
		this.#archiveBytes += chunk.byteLength;
		validateCompressedBytes(this.#archiveBytes);
		this.#archive.push(chunk.slice());
		if (this.#unzipFailure === null) {
			try {
				this.#unzip.push(chunk, final);
			} catch (error) {
				this.#unzipFailure = error;
			}
		}
		if (this.#failure !== null) {
			throw this.#failure;
		}
	}

	finish() {
		const archive = concat(this.#archive, this.#archiveBytes);
		const paths = validateCentralDirectory(archive);
		if (this.#unzipFailure !== null) {
			throw failure("malformed-zip");
		}
		if (
			this.#entryCount !== paths.size ||
			this.#entries.size !== paths.size ||
			[...paths].some((path) => !this.#entries.has(path))
		) {
			throw failure("malformed-zip");
		}
		const manifestEntry = this.#entries.get("manifest.json");
		if (manifestEntry === undefined) {
			throw failure("missing-manifest");
		}
		let text: string;
		try {
			text = decoder.decode(concat(manifestEntry.chunks, manifestEntry.bytes));
		} catch {
			throw failure("manifest-invalid");
		}
		const { manifest, recorded } = readCompatibleManifest(text, this.#release);
		const compiledBackendFiles = new Map<string, Uint8Array>();
		const compiledClientFiles = new Map<string, Uint8Array>();
		const catalogs: Record<string, CompiledCatalog> = {};
		for (const [path, entry] of this.#entries) {
			if (path === "manifest.json") {
				continue;
			}
			const bytes = concat(entry.chunks, entry.bytes);
			if (path === compiledBackendMetadataPath) {
				continue;
			}
			if (isCompiledBackendFilePath(path)) {
				compiledBackendFiles.set(path, bytes);
				continue;
			}
			if (path === compiledClientMetadataPath) {
				continue;
			}
			if (isCompiledClientFilePath(path)) {
				compiledClientFiles.set(path, bytes);
				continue;
			}
			if (isMessagesPath(path)) {
				catalogs[messagesLocale(path)] = this.#readCatalog(bytes);
			}
		}
		const compiledScripts = this.#readCompiledScripts(compiledBackendFiles, manifest);
		const compiledClient = this.#readCompiledClient(compiledClientFiles, manifest);
		if (catalogs[SOURCE_LOCALE] === undefined) {
			throw failure("messages-invalid");
		}
		return {
			manifest,
			catalogs,
			compiledScripts,
			recordedManifest: recorded,
			...(compiledClient === undefined ? {} : { compiledClient }),
		} satisfies PluginArchivePackage;
	}

	#readCatalog(bytes: Uint8Array) {
		try {
			return decodeOrFail(
				Schema.fromJsonString(CompiledCatalog),
				decoder.decode(bytes),
				"messages-invalid",
			);
		} catch {
			throw failure("messages-invalid");
		}
	}

	#readCompiledClient(
		compiledClientFiles: ReadonlyMap<string, Uint8Array>,
		manifest: PluginManifest,
	) {
		const metadataEntry = this.#entries.get(compiledClientMetadataPath);
		if (metadataEntry === undefined) {
			if (compiledClientFiles.size > 0) {
				throw failure("compiled-client-invalid");
			}
			return undefined;
		}
		let metadata: typeof PluginClientArtifactArchiveMetadata.Type;
		try {
			metadata = decodeOrFail(
				Schema.fromJsonString(PluginClientArtifactArchiveMetadata),
				decoder.decode(concat(metadataEntry.chunks, metadataEntry.bytes)),
				"compiled-client-invalid",
			);
		} catch {
			throw failure("compiled-client-invalid");
		}
		if (metadata.files.length > PLUGIN_ARCHIVE_LIMITS.maxCompiledClientFiles) {
			throw failure("compiled-client-file-count-exceeded");
		}
		if (metadata.files.length !== compiledClientFiles.size) {
			throw failure("compiled-client-invalid");
		}
		const files = metadata.files.map((file) => {
			const contents = compiledClientFiles.get(`${compiledClientFilePrefix}${file.name}`);
			if (contents === undefined) {
				throw failure("compiled-client-invalid");
			}
			return { ...file, contents };
		});
		return validateCompiledClientArtifact({ ...metadata, files }, manifest);
	}

	#readCompiledScripts(
		compiledBackendFiles: ReadonlyMap<string, Uint8Array>,
		manifest: PluginArchivePackage["manifest"],
	): ReadonlyArray<PluginArchiveCompiledScript> {
		const metadataEntry = this.#entries.get(compiledBackendMetadataPath);
		const expectedKeys = expectedCompiledScriptKeys(manifest);

		if (expectedKeys.size === 0) {
			if (metadataEntry !== undefined || compiledBackendFiles.size > 0) {
				throw failure("compiled-script-invalid");
			}
			return [];
		}
		if (metadataEntry === undefined) {
			throw failure("compiled-script-invalid");
		}

		let metadata: typeof PluginArchiveCompiledScriptsMetadata.Type;
		try {
			metadata = decodeOrFail(
				Schema.fromJsonString(PluginArchiveCompiledScriptsMetadata),
				decoder.decode(concat(metadataEntry.chunks, metadataEntry.bytes)),
				"compiled-script-invalid",
			);
		} catch {
			throw failure("compiled-script-invalid");
		}
		if (metadata.scripts.length !== expectedKeys.size) {
			throw failure("compiled-script-invalid");
		}

		const compiledKeys = new Set<string>();
		const expectedFiles = new Set<string>();
		let previousKey: string | undefined;
		const compiledScripts = metadata.scripts.map(({ hash, entry, operation }) => {
			validateCompiledScriptEntry(entry);
			const key = compiledScriptKey(entry, operation);
			if (
				(previousKey !== undefined && compareCodeUnits(previousKey, key) >= 0) ||
				!expectedKeys.has(key) ||
				compiledKeys.has(key) ||
				!/^[a-f0-9]{64}$/.test(hash)
			) {
				throw failure("compiled-script-invalid");
			}
			previousKey = key;
			compiledKeys.add(key);

			const javascriptPath = `${compiledBackendFilePrefix}${hash}.js`;
			const javascriptBytes = compiledBackendFiles.get(javascriptPath);
			if (javascriptBytes === undefined || sha256Hex(javascriptBytes) !== hash) {
				throw failure("compiled-script-invalid");
			}
			expectedFiles.add(javascriptPath);

			let javascript: string;
			try {
				javascript = decodeExecutableText(javascriptBytes);
			} catch {
				throw failure("compiled-script-invalid");
			}
			const compiled: PluginArchiveCompiledScript = { entry, javascript };
			return operation === undefined ? compiled : Object.assign(compiled, { operation });
		});
		if (
			compiledKeys.size !== expectedKeys.size ||
			expectedFiles.size !== compiledBackendFiles.size
		) {
			throw failure("compiled-script-invalid");
		}
		return compiledScripts;
	}
}

const readPluginArchiveBytes = (bytes: Uint8Array, release: string) => {
	const reader = new PluginArchiveReader(release);
	reader.push(bytes, true);
	return reader.finish();
};

export const writePluginArchive = (pluginPackage: PluginArchiveInput) => {
	try {
		let manifestBytes: Uint8Array;
		try {
			manifestBytes = encoder.encode(`${JSON.stringify(pluginPackage.manifest)}\n`);
		} catch {
			throw failure("manifest-invalid");
		}
		validateEntryBytes("manifest.json", manifestBytes.byteLength, manifestBytes.byteLength);
		const manifest = decodeOrFail(
			Schema.fromJsonString(PluginManifest),
			decoder.decode(manifestBytes),
			"manifest-invalid",
		);
		const entries: Array<readonly [string, Uint8Array]> = [["manifest.json", manifestBytes]];
		const compiledScripts = validateCompiledScripts(manifest, pluginPackage.compiledScripts ?? []);
		if (compiledScripts.scripts.length > 0) {
			const metadata = { scripts: compiledScripts.scripts };
			const compiledBackendEntries: Array<readonly [string, Uint8Array]> = [
				[compiledBackendMetadataPath, encoder.encode(`${JSON.stringify(metadata, null, "\t")}\n`)],
				...[...compiledScripts.compiledFiles].map(
					([hash, bytes]) => [`${compiledBackendFilePrefix}${hash}.js`, bytes] as const,
				),
			];
			compiledBackendEntries.sort(([left], [right]) => compareCodeUnits(left, right));
			entries.push(...compiledBackendEntries);
		}
		if (pluginPackage.compiledClient !== undefined) {
			const artifact = validateCompiledClientArtifact(pluginPackage.compiledClient, manifest);
			const encodedMetadata = Schema.encodeResult(PluginClientArtifactArchiveMetadata)({
				...artifact,
				files: artifact.files
					.map(({ contents: _contents, ...file }) => file)
					.sort((left, right) => compareCodeUnits(left.name, right.name)),
			});
			if (Result.isFailure(encodedMetadata)) {
				throw failure("compiled-client-invalid");
			}
			const metadata = encodedMetadata.success;
			const compiledClientEntries: Array<readonly [string, Uint8Array]> = [
				[compiledClientMetadataPath, encoder.encode(`${JSON.stringify(metadata, null, "\t")}\n`)],
				...artifact.files.map(
					({ name, contents }) => [`${compiledClientFilePrefix}${name}`, contents] as const,
				),
			];
			compiledClientEntries.sort(([left], [right]) => compareCodeUnits(left, right));
			entries.push(...compiledClientEntries);
		}
		entries.push(...validateCatalogs(pluginPackage.catalogs));
		validateEntries(entries);
		return createPluginArchive(entries);
	} catch (error) {
		throw normalizeError(error);
	}
};

/**
 * Reads an archive that Ryot `release` will run, rejecting one built by an incompatible release
 * (see `pluginManifestCompatibility`).
 */
export const readPluginArchive = (
	input: Uint8Array | AsyncIterable<Uint8Array>,
	release: string,
): Effect.Effect<PluginArchivePackage, PluginArchiveError | PluginArchiveRyotUpgradeRequired> =>
	input instanceof Uint8Array
		? Effect.try({ catch: normalizeError, try: () => readPluginArchiveBytes(input, release) })
		: readPluginArchiveStream(Stream.fromAsyncIterable(input, normalizeError), release);

export const readPluginArchiveStream = <E>(
	input: Stream.Stream<Uint8Array, E>,
	release: string,
): Effect.Effect<PluginArchivePackage, E | PluginArchiveError | PluginArchiveRyotUpgradeRequired> =>
	Effect.gen(function* () {
		const reader = new PluginArchiveReader(release);
		yield* Stream.runForEach(input, (chunk) =>
			Effect.try({ catch: normalizeError, try: () => reader.push(chunk, false) }),
		);
		yield* Effect.try({ catch: normalizeError, try: () => reader.push(new Uint8Array(0), true) });
		return yield* Effect.try({ catch: normalizeError, try: () => reader.finish() });
	});
