import { makeContractClient } from "@ryot-io/contract/client";
import { TemporaryUploadToken } from "@ryot-io/contract/modules/assets/schemas";
import {
	PluginConflictError,
	PluginNotFoundError,
	PluginRequestError,
} from "@ryot-io/contract/modules/plugins/schemas";
import { PluginArchiveError, writePluginArchive } from "@ryot-io/plugin-archive";
import { PLUGIN_SOURCE_MANIFEST_ENTRY } from "@ryot-io/plugin-archive/source";
import { Config, Console, Effect, FileSystem, Path, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import { checkPlugin, readCliRelease } from "./build";
import { formatDiagnostics } from "./diagnostics";
import { collectPluginSourceTree } from "./source";

type PushOptions = { readonly cwd: string; readonly check: boolean; readonly server: string };

export class PushError extends Schema.TaggedError<PushError, { readonly brand: unique symbol }>()(
	"PushError",
	{ message: Schema.String },
) {}

const pushFailure = (error: unknown) => {
	if (error instanceof PushError) {
		return error;
	}
	if (error instanceof PluginRequestError && "diagnostics" in error.reason) {
		return new PushError({
			message: [
				`Push failed with ${error.reason.code}:`,
				...formatDiagnostics(error.reason.diagnostics),
			].join("\n"),
		});
	}
	if (
		error instanceof PluginRequestError ||
		error instanceof PluginConflictError ||
		error instanceof PluginNotFoundError
	) {
		return new PushError({ message: `Push failed with ${error.reason.code}` });
	}
	return new PushError({ message: `Push failed: ${String(error)}` });
};

const pushTarget = Effect.fn("pushTarget")(function* (server: string) {
	const apiKey = yield* Config.Redacted("RYOT_API_KEY").pipe(
		Effect.mapError(
			() => new PushError({ message: "Set RYOT_API_KEY to an API key of the server" }),
		),
	);
	const origin = yield* Effect.try({
		try: () => new URL(server),
		catch: () => new PushError({ message: `Invalid server URL: ${server}` }),
	});
	return { apiKey, apiUrl: `${origin.href.replace(/\/+$/, "")}/api` };
});

const requireManifestEntry = Effect.fn("requireManifestEntry")(function* (cwd: string) {
	const path = yield* Path.Path;
	const fs = yield* FileSystem.FileSystem;
	if (
		yield* fs
			.exists(path.join(cwd, PLUGIN_SOURCE_MANIFEST_ENTRY))
			.pipe(Effect.mapError(pushFailure))
	) {
		return yield* Effect.void;
	}
	return yield* new PushError({
		message: `No ${PLUGIN_SOURCE_MANIFEST_ENTRY} in ${cwd}; run ryot plugin push from the plugin's directory`,
	});
});

/** Reads the source tree and the release to record, building it locally first with `--check`. */
const readPushedSource = Effect.fn("readPushedSource")(function* (cwd: string, check: boolean) {
	if (!check) {
		return { ryotRelease: yield* readCliRelease(), tree: yield* collectPluginSourceTree(cwd) };
	}
	return yield* checkPlugin(cwd);
});

const uploadArchive = Effect.fn("uploadArchive")(function* (
	apiUrl: string,
	client: Effect.Success<ReturnType<typeof makeContractClient>>,
	archive: Uint8Array,
) {
	const http = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk);
	const intent = yield* client.uploads.createIntent({
		payload: {
			kind: "temporary",
			fileName: "plugin.zip",
			size: archive.byteLength,
			contentType: "application/zip",
		},
	});
	const response = yield* http.execute(
		HttpClientRequest.put(new URL(intent.uploadUrl.replace(/^\/+/, ""), `${apiUrl}/`)).pipe(
			HttpClientRequest.setHeaders(intent.headers),
			HttpClientRequest.bodyUint8Array(archive, "application/zip"),
		),
	);
	const { token } = yield* HttpClientResponse.schemaBodyJson(TemporaryUploadToken)(response);
	return token;
});

/** Packs the package at `cwd` as a source archive and pushes it to the server, which builds it. */
export const runPluginPush = Effect.fn("runPluginPush")(function* ({
	cwd,
	check,
	server,
}: PushOptions) {
	const { apiKey, apiUrl } = yield* pushTarget(server);
	yield* requireManifestEntry(cwd);
	const { tree, ryotRelease } = yield* readPushedSource(cwd, check);
	const archive = yield* Effect.try({
		try: () => writePluginArchive({ ryotRelease, source: tree }),
		catch: (error) =>
			new PushError({
				message:
					error instanceof PluginArchiveError
						? `Invalid plugin archive: ${error.reason}`
						: `Unable to create plugin archive: ${String(error)}`,
			}),
	});
	const pushed = yield* Effect.gen(function* () {
		const client = yield* makeContractClient(apiUrl, { "x-api-key": Redacted.value(apiKey) });
		const uploadToken = yield* uploadArchive(apiUrl, client, archive);
		return yield* client.plugins.push({ payload: { uploadToken } });
	}).pipe(Effect.mapError(pushFailure));
	yield* Console.log(
		pushed.status === "pending"
			? `Pushed plugin ${pushed.pluginId} at revision ${pushed.contentHash}, waiting for approval in Ryot`
			: `Pushed plugin ${pushed.pluginId} at revision ${pushed.contentHash}`,
	);
});
