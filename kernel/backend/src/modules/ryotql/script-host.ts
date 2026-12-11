import {
	ExecutionRequest,
	PluginExecutionRequest,
	stampExecutionSource,
} from "@ryot-io/contract/modules/ryotql/request";
import { sandboxHostEffect, sandboxHostFailure } from "@ryot-io/sandbox/host/invocation";
import { DateTime, Effect, Schema } from "effect";

import {
	type AdditionalScriptHostImplementationMap,
	requireSandboxCapabilityInput,
} from "#modules/scripts/authorization/capabilities";
import {
	principalMessageNamespace,
	type ScriptExecutionPrincipal,
} from "#modules/scripts/authorization/principal";
import {
	sandboxDefinitionReadContext,
	sandboxRunAccessClass,
	sandboxRunUserId,
} from "#modules/scripts/host/execution-context";
import { SandboxRepository } from "#modules/scripts/registry/repository";

import { RyotQLEngine } from "./engine";

const decodeUserRequest = Schema.decodeUnknownEffect(Schema.toType(ExecutionRequest));
const decodePluginRequest = Schema.decodeUnknownEffect(Schema.toType(PluginExecutionRequest));

/**
 * Plugin and kernel scripts author inline parameter text in their own catalog, so it is stamped
 * with the run's namespace; other scripts author user text.
 */
const decodeExecutionRequest = (
	principal: Pick<ScriptExecutionPrincipal, "kernelScript" | "pluginRevision">,
	query: unknown,
) => {
	const namespace = principalMessageNamespace(principal);
	return namespace === null
		? decodeUserRequest(query)
		: decodePluginRequest(query).pipe(
				Effect.map((request) => ({
					...request,
					source: stampExecutionSource(namespace, request.source),
				})),
			);
};

export const makeRyotQLScriptHost = Effect.gen(function* () {
	const engine = yield* RyotQLEngine;
	const scripts = yield* SandboxRepository;

	return {
		executeRyotql: (rawInput, query) =>
			requireSandboxCapabilityInput(rawInput, "executeRyotql").pipe(
				Effect.flatMap((input) => {
					const { subject } = input.principal;
					if (
						subject.type === "system" ||
						(subject.type === "automation-run" && subject.executionUserId === null)
					) {
						return sandboxHostEffect(
							Effect.gen(function* () {
								const revision = input.principal.pluginRevision;
								if (revision?.scope !== "system") {
									return yield* sandboxHostFailure(
										"executeRyotql system access requires a pinned plugin script",
										{ operation: "executeRyotql", code: "unavailable-operation" },
									);
								}
								const document = yield* decodeExecutionRequest(input.principal, query);
								return yield* engine.executeForPlugin(
									{
										pluginId: revision.id,
										packageId: revision.packageId,
										pluginRevisionId: revision.revisionId,
										...(yield* scripts.getSchemaScope(revision.revisionId)),
									},
									document,
								);
							}),
						);
					}
					if (subject.type === "publication-visitor") {
						return sandboxHostEffect(
							Effect.flatMap(decodeExecutionRequest(input.principal, query), (document) =>
								engine.readForVisitor(
									{ userId: subject.userId, plugins: subject.plugins, language: subject.language },
									document,
									DateTime.toDateUtc(DateTime.makeUnsafe(input.startedAt)),
								),
							),
						);
					}
					return sandboxHostEffect(
						Effect.gen(function* () {
							const document = yield* decodeExecutionRequest(input.principal, query);
							const userId = sandboxRunUserId(input);
							if (userId === null) {
								return yield* sandboxHostFailure("executeRyotql requires a user execution", {
									operation: "executeRyotql",
									code: "unavailable-operation",
								});
							}
							return yield* engine.readForUser(
								{
									userId,
									accessClass: sandboxRunAccessClass(input),
									definitionContext: sandboxDefinitionReadContext(input),
								},
								document,
								input.principal.metadata.kind === "query"
									? DateTime.toDateUtc(DateTime.makeUnsafe(input.startedAt))
									: undefined,
							);
						}),
					);
				}),
			),
	} satisfies Pick<AdditionalScriptHostImplementationMap, "executeRyotql">;
});
