import { configFromPropertySchema } from "@ryot-io/config";
import { DbError } from "@ryot-io/contract/errors";
import {
	PLUGIN_CONFIG_MAX_BYTES,
	pluginConfigEnvironmentKey,
} from "@ryot-io/contract/modules/plugins/plugin-config";
import { type PluginPackageId, UserId } from "@ryot-io/contract/schema/brands";
import { JsonValue } from "@ryot-io/contract/schema/json";
import type {
	AppPropertyDefinition,
	PropertySchema,
} from "@ryot-io/contract/schema/property-schema";
import { retainPropertySecrets } from "@ryot-io/contract/schema/property-secrets";
import { formatPropertyIssues } from "@ryot-io/contract/schema/property-validation";
import {
	parsePropertyValues,
	parsePropertyValuesSafe,
} from "@ryot-io/contract/schema/property-values";
import { exceedsJsonBytes } from "@ryot-io/ts-utils/json";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { isObjectRecord } from "@ryot-io/ts-utils/predicates";
import { generateId } from "better-auth";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { Context, Effect, Layer, Option, Schema } from "effect";

import { makeManagedAssetReferenceLocker } from "#lib/domain/managed-asset-writes";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/core";

import { availablePluginConfigKeys } from "../catalog/readiness-metadata";
import { pluginConfigLockKey } from "../packages/ingestion-fence";
import { PluginValidationError } from "../packages/validation";
import { PluginConfigEncryptionKey } from "./encryption-key";
import { concretePluginConfigSecretPaths, redactPluginConfig } from "./redaction";

type ConfigRow = typeof tables.pluginConfigRevision.$inferSelect;
type CreateConfigRevisionInput = {
	pluginRevisionId: string;
	ownerUserId: null | string;
	pluginInstallationId: null | string;
	properties: Readonly<Record<string, unknown>>;
	/** A draft configuration runs its owner's workspace build in dry runs, outside any installation. */
	scope: "draft" | "environment" | "installation";
};
const Properties = Schema.Record(Schema.String, JsonValue);
const scopeForOwner = (ownerUserId: null | string) =>
	ownerUserId === null ? ("environment" as const) : ("installation" as const);
const attribution = (
	row: Pick<
		ConfigRow,
		"id" | "ownerUserId" | "encryptionKeyId" | "pluginRevisionId" | "payloadFingerprint"
	>,
) => ({
	id: row.id,
	ownerUserId: row.ownerUserId,
	encryptionKeyId: row.encryptionKeyId,
	scope: scopeForOwner(row.ownerUserId),
	pluginRevisionId: row.pluginRevisionId,
	payloadFingerprint: row.payloadFingerprint,
});

export const pluginConfigTooLargeMessage = `Plugin config exceeds ${PLUGIN_CONFIG_MAX_BYTES} UTF-8 bytes`;

export const isPluginConfigTooLarge = (properties: Readonly<Record<string, unknown>>) =>
	exceedsJsonBytes(properties, PLUGIN_CONFIG_MAX_BYTES);

/**
 * The configuration a revision with `configSchema` runs with: the stored one, or `config` replacing it
 * while keeping stored secrets it omits.
 */
export const resolvePluginConfig = Effect.fn("resolvePluginConfig")(function* (
	configSchema: PropertySchema<unknown>,
	stored: Readonly<Record<string, unknown>>,
	config: undefined | Readonly<Record<string, unknown>>,
) {
	const resolved = yield* parsePropertyValues({
		kind: "Plugin config",
		propertiesSchema: configSchema,
		properties: config === undefined ? stored : retainPropertySecrets(configSchema, stored, config),
	}).pipe(
		Effect.mapError(
			(error) =>
				new PluginValidationError({
					issues: [`Plugin config is invalid: ${formatPropertyIssues(error.issues)}`],
				}),
		),
	);
	if (isPluginConfigTooLarge(resolved)) {
		return yield* new PluginValidationError({ issues: [pluginConfigTooLargeMessage] });
	}
	return resolved;
});

const encodePointerSegment = (value: string) => value.replaceAll("~", "~0").replaceAll("/", "~1");

const decodePointer = (pointer: string) => {
	if (!pointer.startsWith("/")) {
		return null;
	}
	const encoded = pointer.slice(1).split("/");
	if (encoded.some((segment) => /~(?:[^01]|$)/.test(segment))) {
		return null;
	}
	return encoded.map((segment) => segment.replaceAll("~1", "/").replaceAll("~0", "~"));
};

const definitionAtPointer = (schema: PropertySchema<unknown>, path: ReadonlyArray<string>) => {
	let definition: undefined | AppPropertyDefinition<unknown> = schema.fields[path[0] ?? ""];
	for (const segment of path.slice(1)) {
		if (definition?.type === "object") {
			definition = definition.properties[segment];
		} else if (
			definition?.type === "array" &&
			/^(0|[1-9]\d*)$/.test(segment) &&
			Number.isSafeInteger(Number(segment))
		) {
			definition = definition.items;
		} else {
			return undefined;
		}
	}
	return definition;
};

const comparePointerPaths = (left: ReadonlyArray<string>, right: ReadonlyArray<string>) => {
	for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
		const leftSegment = left[index];
		const rightSegment = right[index];
		if (leftSegment === undefined || rightSegment === undefined) {
			return left.length - right.length;
		}
		if (leftSegment === rightSegment) {
			continue;
		}
		if (/^(0|[1-9]\d*)$/.test(leftSegment) && /^(0|[1-9]\d*)$/.test(rightSegment)) {
			const difference = Number(leftSegment) - Number(rightSegment);
			if (difference !== 0) {
				return difference;
			}
		}
		return compareCodeUnits(leftSegment, rightSegment);
	}
	return 0;
};

const addMissingValue = (properties: Record<string, unknown>, path: ReadonlyArray<string>) => {
	let container: unknown = properties;
	for (const [index, segment] of path.entries()) {
		const final = index === path.length - 1;
		if (Array.isArray(container)) {
			if (!/^(0|[1-9]\d*)$/.test(segment)) {
				return false;
			}
			const itemIndex = Number(segment);
			if (!Number.isSafeInteger(itemIndex) || itemIndex > container.length) {
				return false;
			}
			if (final) {
				if (Object.hasOwn(container, itemIndex)) {
					return false;
				}
				container[itemIndex] = null;
				return true;
			}
			if (!Object.hasOwn(container, itemIndex)) {
				return false;
			}
			container = container[itemIndex];
			continue;
		}
		if (!isObjectRecord(container)) {
			return false;
		}
		if (final) {
			if (Object.hasOwn(container, segment)) {
				return false;
			}
			container[segment] = null;
			return true;
		}
		if (!Object.hasOwn(container, segment)) {
			return false;
		}
		container = container[segment];
	}
	return false;
};

const addMissingSecretArrayItems = (
	definition: AppPropertyDefinition<unknown>,
	value: unknown,
	path: ReadonlyArray<string>,
	configured: Set<string>,
	allowedMissingRequiredPaths: Array<ReadonlyArray<string>>,
) => {
	if (definition.type === "object" && isObjectRecord(value)) {
		for (const [key, childDefinition] of Object.entries(definition.properties)) {
			addMissingSecretArrayItems(
				childDefinition,
				value[key],
				[...path, key],
				configured,
				allowedMissingRequiredPaths,
			);
		}
	} else if (definition.type === "array" && Array.isArray(value)) {
		if (definition.items.secret === true) {
			const minimum = definition.validation?.minItems ?? 0;
			for (let index = value.length; index < minimum; index += 1) {
				const itemPath = [...path, String(index)];
				value.push(null);
				configured.add(`/${itemPath.map(encodePointerSegment).join("/")}`);
				allowedMissingRequiredPaths.push(itemPath);
			}
			return;
		}
		for (const [index, item] of value.entries()) {
			addMissingSecretArrayItems(
				definition.items,
				item,
				[...path, String(index)],
				configured,
				allowedMissingRequiredPaths,
			);
		}
	}
};

const stripConfiguredSecrets = (
	definition: AppPropertyDefinition<unknown>,
	value: unknown,
	path: string,
	configured: ReadonlySet<string>,
) => {
	if (definition.type === "object" && isObjectRecord(value)) {
		for (const [key, childDefinition] of Object.entries(definition.properties)) {
			const childPath = `${path}/${encodePointerSegment(key)}`;
			if (configured.has(childPath)) {
				Reflect.deleteProperty(value, key);
			} else {
				stripConfiguredSecrets(childDefinition, value[key], childPath, configured);
			}
		}
	} else if (definition.type === "array" && Array.isArray(value)) {
		for (let index = value.length - 1; index >= 0; index -= 1) {
			const childPath = `${path}/${index}`;
			if (configured.has(childPath)) {
				value.splice(index, 1);
			} else {
				stripConfiguredSecrets(definition.items, value[index], childPath, configured);
			}
		}
	}
};

export const validateRestoredProperties = Effect.fn(function* (
	properties: Readonly<Record<string, unknown>>,
	propertiesSchema: PropertySchema<unknown>,
	configuredSecretPaths: ReadonlyArray<string>,
	allowMissingRequiredSecrets: boolean,
) {
	const configured = new Set<string>();
	const allowedMissingRequiredPaths: Array<ReadonlyArray<string>> = [];
	const candidate = structuredClone(properties) as Record<string, unknown>;
	for (const pointer of configuredSecretPaths) {
		const path = decodePointer(pointer);
		if (
			!path ||
			configured.has(pointer) ||
			definitionAtPointer(propertiesSchema, path)?.secret !== true
		) {
			return yield* new DbError({
				message: "Restored plugin configuration has invalid secret redactions",
			});
		}
		configured.add(pointer);
		allowedMissingRequiredPaths.push(path);
	}
	for (const path of allowedMissingRequiredPaths.sort(comparePointerPaths)) {
		if (!addMissingValue(candidate, path)) {
			return yield* new DbError({
				message: "Restored plugin configuration has invalid secret redactions",
			});
		}
	}
	if (allowMissingRequiredSecrets) {
		for (const [key, definition] of Object.entries(propertiesSchema.fields)) {
			addMissingSecretArrayItems(
				definition,
				candidate[key],
				[key],
				configured,
				allowedMissingRequiredPaths,
			);
		}
		allowedMissingRequiredPaths.push(
			...concretePluginConfigSecretPaths(propertiesSchema, properties),
		);
	}
	const redactedSchema = redactPluginConfig(propertiesSchema, {}).configSchema;
	const parsed = yield* parsePropertyValues({
		properties: candidate,
		kind: "Plugin config",
		allowedMissingRequiredPaths,
		propertiesSchema: redactedSchema,
	}).pipe(
		Effect.mapError(
			() =>
				new DbError({
					message: "Plugin configuration does not match the selected package revision",
				}),
		),
	);
	for (const [key, definition] of Object.entries(redactedSchema.fields)) {
		const path = `/${encodePointerSegment(key)}`;
		if (configured.has(path)) {
			Reflect.deleteProperty(parsed, key);
		} else {
			stripConfiguredSecrets(definition, parsed[key], path, configured);
		}
	}
	const final = parsePropertyValuesSafe({
		properties: parsed,
		kind: "Plugin config",
		propertiesSchema: redactedSchema,
	});
	return { needsConfiguration: !final.success, properties: final.success ? final.data : parsed };
});

export class PluginConfigRevisions extends Context.Service<PluginConfigRevisions>()(
	"@ryot-io/kernel-backend/modules/plugins/configuration/revisions/PluginConfigRevisions",
	{
		make: Effect.gen(function* () {
			const database = yield* DatabaseSession;
			const assetReferences = yield* makeManagedAssetReferenceLocker;
			const encryptionKey = yield* PluginConfigEncryptionKey;
			const lock = Effect.fn("PluginConfigRevisions.lock")(function* (pluginId: string) {
				yield* database.run((db) =>
					db.execute(sql`select pg_advisory_xact_lock(hashtext(${pluginConfigLockKey(pluginId)}))`),
				);
			});
			const decrypt = (row: ConfigRow) =>
				encryptionKey.load.pipe(
					Effect.flatMap((encryption) => encryption.decrypt(row, attribution(row))),
					Effect.flatMap(Schema.decodeUnknownEffect(Properties)),
					Effect.mapError(
						() =>
							new DbError({
								message: `Plugin configuration ${row.id} is unavailable or failed authentication`,
							}),
					),
				);
			const read = Effect.fn("PluginConfigRevisions.read")(function* (input: {
				id: string;
				pluginRevisionId: string;
				ownerUserId: null | string;
				pluginInstallationId?: null | string;
			}) {
				const [row] = yield* database.run((db) =>
					db
						.select()
						.from(tables.pluginConfigRevision)
						.where(eq(tables.pluginConfigRevision.id, input.id))
						.limit(1),
				);
				if (
					!row ||
					row.pluginRevisionId !== input.pluginRevisionId ||
					row.ownerUserId !== input.ownerUserId ||
					(input.pluginInstallationId !== undefined &&
						row.pluginInstallationId !== input.pluginInstallationId)
				) {
					return yield* new DbError({ message: "Invalid pinned plugin configuration ownership" });
				}
				return yield* decrypt(row);
			});
			const createRevision = Effect.fn(function* (
				input: CreateConfigRevisionInput,
				configuredSecretPaths?: ReadonlyArray<string>,
				allowMissingRequiredSecrets?: boolean,
			) {
				const encryption = yield* encryptionKey.load;
				const [revision] = yield* database.run((db) =>
					db
						.select({
							pluginId: tables.pluginRevision.pluginId,
							configSchema: tables.pluginRevision.configSchema,
							oauthProviders: tables.pluginRevision.oauthProviders,
						})
						.from(tables.pluginRevision)
						.where(eq(tables.pluginRevision.id, input.pluginRevisionId))
						.limit(1),
				);
				if (!revision) {
					return yield* new DbError({ message: "Plugin revision is unavailable" });
				}
				yield* lock(revision.pluginId);
				const [plugin] = yield* database.run((db) =>
					db.select().from(tables.plugin).where(eq(tables.plugin.id, revision.pluginId)).limit(1),
				);
				if (
					!plugin ||
					(input.scope === "environment"
						? plugin.ownerId !== null ||
							input.ownerUserId !== null ||
							input.pluginInstallationId !== null
						: plugin.ownerId === null ||
							input.ownerUserId !== plugin.ownerId ||
							(input.pluginInstallationId === null) !== (input.scope === "draft"))
				) {
					return yield* new DbError({ message: "Invalid configuration revision ownership" });
				}
				const { pluginInstallationId } = input;
				if (input.scope === "installation" && pluginInstallationId) {
					const [installation] = yield* database.run((db) =>
						db
							.select()
							.from(tables.pluginInstallation)
							.where(eq(tables.pluginInstallation.id, pluginInstallationId))
							.limit(1),
					);
					if (
						!installation ||
						installation.userId !== input.ownerUserId ||
						installation.pluginId !== plugin.id ||
						installation.uninstalledAt !== null
					) {
						return yield* new DbError({ message: "Invalid configuration installation ownership" });
					}
				}
				const restored =
					configuredSecretPaths === undefined
						? {
								needsConfiguration: false,
								properties: yield* parsePropertyValues({
									kind: "Plugin config",
									properties: input.properties,
									propertiesSchema: revision.configSchema,
								}).pipe(
									Effect.mapError(
										() =>
											new DbError({
												message:
													"Plugin configuration does not match the selected package revision",
											}),
									),
								),
							}
						: yield* validateRestoredProperties(
								input.properties,
								revision.configSchema,
								configuredSecretPaths,
								allowMissingRequiredSecrets ?? false,
							);
				const properties = restored.properties;
				if (isPluginConfigTooLarge(properties)) {
					return yield* new DbError({ message: pluginConfigTooLargeMessage });
				}
				yield* assetReferences.lock([
					{
						properties,
						propertiesSchema: revision.configSchema,
						ownerUserId: input.ownerUserId === null ? null : UserId.make(input.ownerUserId),
					},
				]);
				const payloadFingerprint = yield* encryption
					.fingerprint(properties)
					.pipe(
						Effect.mapError(() => new DbError({ message: "Configuration fingerprint failed" })),
					);
				const rows = yield* database.run((db) =>
					db
						.select()
						.from(tables.pluginConfigRevision)
						.where(
							and(
								eq(tables.pluginConfigRevision.pluginRevisionId, input.pluginRevisionId),
								isNotNull(tables.pluginConfigRevision.encryptedPayload),
							),
						),
				);
				for (const row of rows) {
					if (
						row.ownerUserId === input.ownerUserId &&
						row.pluginInstallationId === input.pluginInstallationId &&
						encryption.hasKey(row.encryptionKeyId) &&
						row.payloadFingerprint === payloadFingerprint
					) {
						yield* decrypt(row);
						return row.id;
					}
				}
				const identity = {
					id: generateId(),
					payloadFingerprint,
					ownerUserId: input.ownerUserId,
					encryptionKeyId: encryption.activeKeyId,
					pluginRevisionId: input.pluginRevisionId,
				};
				const envelope = yield* encryption
					.encrypt(properties, attribution(identity))
					.pipe(Effect.mapError(() => new DbError({ message: "Configuration encryption failed" })));
				yield* database.run((db) =>
					db
						.insert(tables.pluginConfigRevision)
						.values({
							...identity,
							...envelope,
							pluginInstallationId: input.pluginInstallationId,
							configuredKeys: availablePluginConfigKeys(
								revision.configSchema,
								revision.oauthProviders ?? [],
								properties,
							),
						}),
				);
				return identity.id;
			});
			const create = Effect.fn("PluginConfigRevisions.create")((input: CreateConfigRevisionInput) =>
				createRevision(input),
			);
			const createForRestore = Effect.fn("PluginConfigRevisions.createForRestore")((
				input: CreateConfigRevisionInput & {
					allowMissingRequiredSecrets: boolean;
					configuredSecretPaths: ReadonlyArray<string>;
				},
			) => {
				const { configuredSecretPaths, allowMissingRequiredSecrets, ...revisionInput } = input;
				return createRevision(revisionInput, configuredSecretPaths, allowMissingRequiredSecrets);
			});
			const validateKeys = Effect.fn("PluginConfigRevisions.validateKeys")(function* () {
				yield* encryptionKey.load;
				return undefined;
			});
			const resolveEnvironment = Effect.fn("PluginConfigRevisions.resolveEnvironment")(
				function* (input: {
					pluginId: string;
					pluginRevisionId: string;
					packageId: PluginPackageId;
				}) {
					yield* lock(input.pluginId);
					const [owner] = yield* database.run((db) =>
						db
							.select({
								packageId: tables.plugin.packageId,
								configSchema: tables.pluginRevision.configSchema,
							})
							.from(tables.plugin)
							.innerJoin(
								tables.pluginRevision,
								eq(tables.pluginRevision.id, tables.plugin.activeRevisionId),
							)
							.where(
								and(
									eq(tables.plugin.id, input.pluginId),
									eq(tables.pluginRevision.id, input.pluginRevisionId),
									sql`${tables.plugin.ownerId} is null`,
								),
							)
							.limit(1),
					);
					if (!owner || owner.packageId !== input.packageId) {
						return yield* new DbError({
							message: "Environment configuration package ownership is invalid",
						});
					}
					yield* validateKeys();
					const loaded = yield* configFromPropertySchema(owner.configSchema, ([key]) =>
						pluginConfigEnvironmentKey(input.packageId, key ?? ""),
					).pipe(
						Effect.mapError(
							() =>
								new DbError({
									message: `Environment configuration for plugin ${input.packageId} is invalid`,
								}),
						),
					);
					const properties = Object.fromEntries(
						Object.entries(loaded).flatMap(([key, value]) => {
							if (!Option.isOption(value)) {
								return [[key, value]];
							}
							return Option.isSome(value) ? [[key, value.value]] : [];
						}),
					);
					return yield* create({
						properties,
						ownerUserId: null,
						scope: "environment",
						pluginInstallationId: null,
						pluginRevisionId: input.pluginRevisionId,
					});
				},
			);
			return { lock, read, create, decrypt, validateKeys, createForRestore, resolveEnvironment };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(PluginConfigEncryptionKey.layer),
	);
}
