import { DemoOperationProtected } from "@ryot-io/contract/auth-middleware";
import { PluginConfigRevisionId, PluginId, UserId } from "@ryot-io/contract/schema/brands";
import { DateTime, Effect, Layer, Schema } from "effect";
import { SecureRandom } from "effect/crypto";

import {
	ComputedQueries,
	ComputedQueryFailed,
	type ComputedQueryRun,
	ComputedQueryUnavailable,
} from "#modules/ryotql/computed";
import { ScriptCalls } from "#modules/scripts/executions/calls";
import { SandboxRepository } from "#modules/scripts/registry/repository";
import { mapDatabaseErrors } from "#platform/db/errors";
import { DatabaseSession } from "#platform/db/session";

import { PluginRuntimeResolver } from "../catalog/runtime-resolver";

export const ComputedQueriesLive = Layer.effect(
	ComputedQueries,
	Effect.gen(function* () {
		const database = yield* DatabaseSession;
		const scripts = yield* SandboxRepository;
		const runtime = yield* PluginRuntimeResolver;
		const calls = yield* ScriptCalls;
		const random = yield* SecureRandom.SecureRandom;

		const principal = Effect.fn("ComputedQueries.principal")(function* (run: ComputedQueryRun) {
			const { pin } = run;
			const userId = UserId.make(run.subject.userId);
			const script = yield* runtime.findRevisionScript(pin.revisionId, run.scriptSlug);
			if (script?.metadata.kind !== "query") {
				return null;
			}
			const { subject } = run;
			if (subject.type === "publication-visitor") {
				return yield* scripts.pinnedPrincipal(script.id, {
					userId,
					type: subject.type,
					language: subject.language,
					plugins: subject.plugins.map((plugin) => PluginId.make(plugin)),
				});
			}
			if (!pin.draft) {
				return yield* scripts.pinnedPrincipal(script.id, {
					userId,
					type: "user",
					accessClass: subject.accessClass,
				});
			}
			return yield* mapDatabaseErrors(
				database.transaction(
					Effect.gen(function* () {
						const configRevisionId = yield* runtime.draftConfigRevision({
							userId,
							pluginId: pin.pluginId,
							revisionId: pin.revisionId,
						});
						return yield* scripts.pinnedPrincipal(
							script.id,
							{ userId, type: "user", dryRun: true, accessClass: subject.accessClass },
							{
								expectedRevision: {
									id: pin.pluginId,
									revisionId: pin.revisionId,
									configRevisionId: PluginConfigRevisionId.make(configRevisionId),
								},
							},
						);
					}),
				),
			);
		});

		return ComputedQueries.of({
			run: Effect.fn("ComputedQueries.run")(function* (run) {
				const pinned = yield* principal(run).pipe(
					Effect.catchTag("SandboxRunError", () => Effect.succeed(null)),
					Effect.catch((error) =>
						Effect.logError("Computed query could not pin its script", error).pipe(
							Effect.andThen(Effect.fail(new ComputedQueryFailed({ logs: [] }))),
						),
					),
				);
				if (!pinned) {
					return yield* new ComputedQueryUnavailable();
				}
				const result = yield* calls.run(
					{
						principal: pinned,
						input: run.arguments,
						startedAt: DateTime.formatIso(run.startedAt),
						executionId: `plugin-query-${yield* random.uuidV4()}`,
						lane: run.subject.type === "publication-visitor" ? "background" : "interactive",
					},
					Schema.Unknown,
				);
				if (result.error?.data?.code === "demo-operation-protected") {
					return yield* new DemoOperationProtected({
						reason: { code: "demo-operation-protected" },
					});
				}
				if (result.error) {
					yield* Effect.logWarning("Computed query script failed", result.error);
					return yield* new ComputedQueryFailed({ logs: result.logs });
				}
				return result.output;
			}),
		});
	}),
);
