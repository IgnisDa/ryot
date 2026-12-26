import { DemoOperationProtected } from "@ryot-io/contract/auth-middleware";
import { notFound, schemaValidationFailed } from "@ryot-io/contract/errors";
import { CommittedChanges } from "@ryot-io/contract/modules/changes/change-set";
import { PluginOperationJsonSchema } from "@ryot-io/contract/modules/plugins/manifest/scripts";
import { PluginInvokeResult } from "@ryot-io/contract/modules/plugins/schemas";
import { ExecutionRequest } from "@ryot-io/contract/modules/ryotql/request";
import { toAgentJsonSchema } from "@ryot-io/contract/schema/agent-tool";
import { PluginId, PluginRevisionId } from "@ryot-io/contract/schema/brands";
import {
	type Capability,
	capabilityOwner,
	KERNEL_CAPABILITY_OWNER,
	operationCapabilityHints,
	pluginOperationCapabilityId,
	pluginQueryCapabilityId,
	readHints,
} from "@ryot-io/contract/schema/capability";
import { type Entitlement, isEntitled } from "@ryot-io/contract/schema/entitlement";
import { JsonValue } from "@ryot-io/contract/schema/json";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { sha256Base64Url } from "@ryot-io/ts-utils/crypto";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { sortBy } from "@ryot-io/ts-utils/lodash";
import { Cache, Context, Duration, Effect, Layer, Schema } from "effect";

import type { AuthService } from "#modules/accounts/auth/service";
import {
	DefinitionCatalog,
	resolveDeclaredQuery,
	type UserPlugin,
} from "#modules/definitions/catalog";
import { PluginRuntimeResolver } from "#modules/plugins/catalog/runtime-resolver";
import { userOperationAccessFailure } from "#modules/plugins/operations/access";
import { OperationsService } from "#modules/plugins/operations/service";
import { RyotQLService } from "#modules/ryotql/service";
import { EntitlementService } from "#platform/entitlements";
import { MessageRegistry } from "#platform/messages";
import { CurrentUsageOrigin } from "#platform/usage";

import { modelDisplayText } from "./data-catalog";
import {
	computedQueryInput,
	computedQueryOutput,
	declaredQueryInput,
	encodeRyotQLResponse,
	makeKernelCapabilities,
	ryotqlOutput,
} from "./kernel-capabilities";

export type AgentAccount = { readonly actor?: string } & Effect.Success<
	ReturnType<AuthService["Service"]["resolveTrustedAccount"]>
>;
type CapabilityInvocation = { readonly idempotencyKey?: string };
type CatalogEntry = {
	readonly capability: Capability;
	readonly entitlement?: undefined | Entitlement;
};

const committedOutput = toAgentJsonSchema(Schema.toCodecJson(CommittedChanges));

const isJsonSchemaObject = Schema.is(PluginOperationJsonSchema);

const operationOutput = (result: PluginOperationJsonSchema): PluginOperationJsonSchema => {
	const { $defs: resultDefinitions, ...resultSchema } = result;
	const { $defs: committedDefinitions, ...committedSchema } = committedOutput;
	const definitions = Object.fromEntries(
		[committedDefinitions, resultDefinitions].filter(isJsonSchemaObject).flatMap(Object.entries),
	);
	return {
		type: "object",
		additionalProperties: false,
		required: ["result", "committed"],
		properties: { result: resultSchema, committed: committedSchema },
		...(Object.keys(definitions).length > 0 ? { $defs: definitions } : {}),
	};
};

export const capabilityPin = (capability: Capability) =>
	sha256Base64Url(stableStringify(capability));

const servesQueries = (plugin: UserPlugin) =>
	plugin.health === "ready" && plugin.isDefinitionEffective && plugin.isExecutable;

export class CapabilityCatalog extends Context.Service<CapabilityCatalog>()(
	"@ryot-io/kernel-backend/modules/agent-tools/catalog/CapabilityCatalog",
	{
		make: Effect.gen(function* () {
			const kernel = yield* makeKernelCapabilities;
			const runtime = yield* PluginRuntimeResolver;
			const operations = yield* OperationsService;
			const catalogs = yield* DefinitionCatalog;
			const ryotql = yield* RyotQLService;
			const entitlements = yield* EntitlementService;
			const messages = yield* MessageRegistry;
			const computedOutputs = yield* Cache.makeWith(
				(revisionId: string) =>
					Effect.map(
						ryotql.computedRowSchemas(revisionId),
						(scripts) =>
							new Map(
								Array.from(scripts, ([scriptSlug, rows]) => [
									scriptSlug,
									computedQueryOutput(
										Object.fromEntries(
											Object.entries(rows).map(([name, { schema }]) => [name, schema]),
										),
									),
								]),
							),
					),
				{ capacity: 256, timeToLive: () => Duration.infinity },
			);
			const declaredQueries = Effect.fn("CapabilityCatalog.declaredQueries")(function* (
				account: AgentAccount,
			) {
				const catalog = yield* catalogs.forUser(account.user.id);
				const active = yield* entitlements.current;
				const render = yield* messages.modelRenderer(
					catalog.plugins.map((plugin) => plugin.pluginId),
				);
				const title = modelDisplayText(render);
				const entries: CatalogEntry[] = [];
				for (const plugin of catalog.plugins.filter(servesQueries)) {
					const revision = yield* catalogs.revision(plugin.activeRevisionId);
					for (const [query, declaration] of Object.entries(revision.sections.queries ?? {})) {
						const resolved = resolveDeclaredQuery(PluginId.make(plugin.pluginId), declaration);
						if (!resolved || !isEntitled(active, resolved.entitlement)) {
							continue;
						}
						const output =
							resolved.kind === "document"
								? ryotqlOutput
								: (yield* Cache.get(computedOutputs, plugin.activeRevisionId)).get(
										resolved.scriptSlug,
									);
						if (output === undefined) {
							continue;
						}
						entries.push({
							entitlement: resolved.entitlement,
							capability: {
								output,
								hints: readHints,
								title: declaration.title,
								description: declaration.description,
								id: pluginQueryCapabilityId(plugin.packageId, query),
								input:
									resolved.kind === "document"
										? declaredQueryInput(resolved.document, title)
										: computedQueryInput(resolved, title),
								source: {
									query,
									scope: plugin.scope,
									kind: "declared-query",
									pluginId: plugin.pluginId,
									packageId: plugin.packageId,
									revisionId: plugin.activeRevisionId,
								},
							},
						});
					}
				}
				return entries;
			});
			const operationEntries = Effect.fn("CapabilityCatalog.operationEntries")(function* (
				account: AgentAccount,
			) {
				const available = yield* runtime.listOperationsAvailableToUser(account.user.id);
				const active = yield* entitlements.current;
				return available.flatMap(({ plugin, operation }): CatalogEntry[] => {
					if (plugin.pluginConfigRevisionId === null) {
						return [];
					}
					const accessClass = account.authorization.accessClass;
					if (
						accessClass === "demo" ||
						userOperationAccessFailure({
							operation,
							accessClass,
							entitlements: active,
							pluginScope: plugin.scope,
						})
					) {
						return [];
					}
					return [
						{
							capability: {
								input: operation.input,
								title: operation.title,
								description: operation.description,
								output: operationOutput(operation.output),
								hints: operationCapabilityHints(operation.hints),
								id: pluginOperationCapabilityId(plugin.packageId, operation.slug),
								source: {
									kind: "operation",
									packageId: plugin.packageId,
									operationSlug: operation.slug,
									contentHash: plugin.contentHash,
									revisionId: plugin.pluginRevisionId,
									installationId: plugin.installationId,
									configRevisionId: plugin.pluginConfigRevisionId,
								},
							},
						},
					];
				});
			});
			const entries = Effect.fn("CapabilityCatalog.entries")(function* (account: AgentAccount) {
				const kernelEntries = kernel.capabilities
					.filter(
						(capability) =>
							account.authorization.accessClass !== "demo" || capability.hints.readOnly,
					)
					.map((capability) => ({ capability }));
				return sortBy(
					[
						...kernelEntries,
						...(yield* declaredQueries(account)),
						...(yield* operationEntries(account)),
					],
					(entry) => entry.capability.id,
				);
			});
			const list = (account: AgentAccount) =>
				entries(account).pipe(Effect.map((all) => all.map((entry) => entry.capability)));
			const namespaces = Effect.fn("CapabilityCatalog.namespaces")(function* (
				account: AgentAccount,
				capabilities: readonly Capability[],
			) {
				const owned = Object.groupBy(capabilities, (capability) => capabilityOwner(capability.id));
				const entry = (namespace: string, description: string, instructions: null | string) => {
					const members = owned[namespace] ?? [];
					return {
						namespace,
						description,
						capabilities: members.length,
						writes: members.filter((capability) => !capability.hints.readOnly).length,
						...(instructions === null ? {} : { instructions }),
					};
				};
				const { plugins } = yield* catalogs.forUser(account.user.id);
				const guided = new Map<string, null | string>(
					yield* Effect.forEach(
						plugins.filter(
							(plugin) => owned[plugin.packageId] !== undefined || servesQueries(plugin),
						),
						(plugin) =>
							Effect.map(
								catalogs.revision(plugin.activeRevisionId),
								({ sections }) => [plugin.packageId, sections.agentInstructions] as const,
							),
					),
				);
				const listed = Array.from(new Set([...Object.keys(owned), ...guided.keys()]))
					.filter(
						(namespace) =>
							namespace !== KERNEL_CAPABILITY_OWNER &&
							(owned[namespace] !== undefined || guided.get(namespace) != null),
					)
					.map((namespace) =>
						entry(
							namespace,
							`Operations and declared queries of the ${namespace} plugin`,
							guided.get(namespace) ?? null,
						),
					);
				return [
					entry(
						KERNEL_CAPABILITY_OWNER,
						"Ryot data schemas, inline RyotQL queries, collections, saved views and private page drafts",
						null,
					),
					...sortBy(listed, (listing) => listing.namespace),
				];
			});
			const resolve = Effect.fn("CapabilityCatalog.resolve")(function* (
				account: AgentAccount,
				id: string,
			) {
				const entry = (yield* entries(account)).find((candidate) => candidate.capability.id === id);
				if (!entry) {
					return yield* notFound(kernelMessage("error.agent-tools.unknown-capability", { id }));
				}
				return entry;
			});
			const invoke = Effect.fn("CapabilityCatalog.invoke")(
				function* (
					account: AgentAccount,
					entry: CatalogEntry,
					input: JsonValue,
					invocation: CapabilityInvocation,
				) {
					const { user, authorization } = account;
					const { capability } = entry;
					const source = capability.source;
					if (authorization.accessClass === "demo" && !capability.hints.readOnly) {
						return yield* new DemoOperationProtected({
							reason: { code: "demo-operation-protected" },
						});
					}
					if (source.kind === "kernel") {
						return yield* kernel.handle(
							capability.id,
							{
								user,
								authorization,
								actor: account.actor ?? "assistant",
								accessClass: authorization.accessClass,
								...(invocation.idempotencyKey === undefined
									? {}
									: { idempotencyKey: invocation.idempotencyKey }),
							},
							input,
						);
					}
					if (source.kind === "declared-query") {
						yield* entitlements.require(entry.entitlement);
						const value = yield* Schema.decodeUnknownEffect(
							Schema.Record(Schema.String, JsonValue),
						)(input).pipe(Effect.mapError((error) => schemaValidationFailed(error.issue)));
						const request = yield* Schema.decodeEffect(ExecutionRequest)({
							...value,
							source: {
								kind: "plugin",
								scope: source.scope,
								query: source.query,
								packageId: source.packageId,
							},
						}).pipe(Effect.mapError((error) => schemaValidationFailed(error.issue)));
						return yield* ryotql
							.executeForUser(
								user.id,
								user.preferences.contentLanguage,
								"plugin",
								request,
								"sandbox",
								authorization.accessClass,
								{
									pluginId: PluginId.make(source.pluginId),
									pluginRevisionId: PluginRevisionId.make(source.revisionId),
								},
							)
							.pipe(Effect.flatMap(encodeRyotQLResponse));
					}
					const operationInput = {
						payload: input,
						packageId: source.packageId,
						writeConfirmed: true as const,
						contentHash: source.contentHash,
						operationSlug: source.operationSlug,
						sourcePin: {
							revisionId: source.revisionId,
							installationId: source.installationId,
							configRevisionId: source.configRevisionId,
						},
						...(invocation.idempotencyKey === undefined
							? {}
							: { idempotencyKey: invocation.idempotencyKey }),
					};
					const result = yield* operations.invokeTrusted({ ...operationInput, userId: user.id });
					return yield* Schema.encodeEffect(Schema.toCodecJson(PluginInvokeResult))(result).pipe(
						Effect.orDie,
					);
				},
				(invoked, { actor = "assistant" }) =>
					Effect.provideService(
						invoked,
						CurrentUsageOrigin,
						actor === "assistant" ? "assistant" : "other-app",
					),
			);
			return { list, invoke, resolve, namespaces };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
