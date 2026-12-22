import { expect } from "bun:test";

import { SandboxRunError } from "@ryot-io/contract/errors";
import { definitionOwner } from "@ryot-io/contract/modules/plugins/references";
import { EntityId, UserId } from "@ryot-io/contract/schema/brands";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { randomUuid } from "@ryot-io/testing/random";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { and, eq } from "drizzle-orm";
import { DateTime, Deferred, Effect, Fiber, Layer } from "effect";

import { EnrichmentRequests } from "#modules/entities/enrichment/requests";
import { DomainWriteChecks } from "#modules/entities/write-context";
import { PluginRuntimeResolver } from "#modules/plugins/catalog/runtime-resolver";
import {
	installRevisionPackage,
	revisionDatabaseLayer,
	revisionPackage,
	revisionScripts,
} from "#modules/plugins/packages/revision.test-support";
import { ScriptExecutionService } from "#modules/scripts/executions/service";
import { SandboxWorkflowPinning } from "#modules/scripts/executions/workflow";
import { SandboxPluginScriptResolver } from "#modules/scripts/registry/plugin-script-resolver";
import { SandboxWorkflowReferenceRepository } from "#modules/scripts/registry/workflow-references";
import { DatabaseSession } from "#platform/db/session";
import { JobQueue } from "#platform/jobs/queue";
import * as tables from "#schema/tables/combined";
import { deferredCompletionsTestLayer } from "#testing/effect";

import { TranslationsRepository } from "./repository";
import { type RequestFillInput, TranslationsService } from "./service";
import { EntityTranslationJob } from "./translation-request";

const dependencies = Layer.mergeAll(
	TranslationsRepository.layer,
	Layer.mock(DomainWriteChecks)({}),
	EnrichmentRequests.layer,
	JobQueue.layer,
	SandboxWorkflowPinning.layer.pipe(Layer.provide(Layer.mock(SandboxPluginScriptResolver)({}))),
).pipe(Layer.provideMerge(revisionDatabaseLayer), Layer.provide(deferredCompletionsTestLayer));

const harness = Effect.fnUntraced(function* (
	options: { interleave?: boolean; failAfterRetain?: boolean } = {},
) {
	const session = yield* DatabaseSession;
	const requests = yield* EnrichmentRequests;
	const pinning = yield* SandboxWorkflowPinning;
	const references = yield* SandboxWorkflowReferenceRepository;
	const runtime = yield* PluginRuntimeResolver;
	const slug = `translation-admission-${yield* randomUuid}`;
	const original = revisionPackage(slug, "one", "record");
	const translated = {
		translationInputs: { record: [] },
		providerOperations: ["details", "search", "translate"] as const,
	};
	const manifest = {
		...original.manifest,
		scripts: original.manifest.scripts.map((script) =>
			script.kind === "provider" ? Object.assign({}, script, translated) : script,
		),
	};
	const installed = yield* installRevisionPackage({
		...original,
		manifest,
		scripts: revisionScripts(manifest, "one"),
	});
	const userId = UserId.make("owner");
	const account = yield* requests.account(userId);
	assert(account);
	const provider = yield* runtime.findProviderAvailableToUserByReference(userId, {
		slug: `${slug}-provider`,
		owner: definitionOwner(installed.pluginId),
	});
	assert(provider);
	const entityId = EntityId.make(`translation-${yield* randomUuid}`);
	const populatedAt = yield* DateTime.nowAsDate;
	yield* session.run((db) =>
		db
			.insert(tables.entity)
			.values({
				populatedAt,
				id: entityId,
				externalId: "record",
				providerId: provider.id,
				name: "Canonical record",
				entitySchemaSlug: "record",
				entitySchemaPluginId: installed.pluginId,
			}),
	);
	const entered = yield* Deferred.make<void>();
	const resume = yield* Deferred.make<void>();
	const registrationCalls: string[] = [];
	const sandbox = ScriptExecutionService.of({
		enqueue: () => Effect.die("unused"),
		getResult: () => Effect.die("unused"),
		executeScript: () => Effect.die("unused"),
		executeWorkflow: () => Effect.die("unused"),
		resolveWorkflowScript: () => Effect.die("unused"),
		enqueuePluginWorkflow: () => Effect.die("unused"),
		getPluginWorkflowResult: () => Effect.die("unused"),
		releaseWorkflowRegistration: () =>
			Effect.die("Admission must never release the winning registration"),
		preRegisterPluginWorkflow: (input) =>
			Effect.gen(function* () {
				registrationCalls.push(input.executionId);
				if (options.interleave && registrationCalls.length === 1) {
					yield* Deferred.succeed(entered, undefined);
					yield* Deferred.await(resume);
				}
				const pin = yield* pinning.establish(
					{
						input: {},
						lane: "background",
						resolutionMode: "exact",
						scriptId: input.scriptId,
						executionId: input.executionId,
						subject: { type: "user", userId: input.executingUserId },
					},
					input.executionId,
					input.pluginId,
					(principal) =>
						Effect.gen(function* () {
							if (input.retain) {
								yield* input.retain(principal);
							}
							if (options.failAfterRetain) {
								return yield* new SandboxRunError({
									kind: "infrastructure",
									message: "After retain failure",
								});
							}
							return yield* Effect.void;
						}),
				);
				if (!pin.principal.pluginRevision) {
					return yield* new SandboxRunError({
						kind: "missing-artifact",
						message: "Missing test pin",
					});
				}
				return { ...pin, pluginRevision: pin.principal.pluginRevision };
			}),
	});
	const translations = yield* TranslationsService.make.pipe(
		Effect.provideService(ScriptExecutionService, sandbox),
	);
	const queued = session
		.run((db) =>
			db
				.select({ key: tables.job.key, priority: tables.job.priority })
				.from(tables.job)
				.innerJoin(
					tables.entityEnrichmentRequest,
					eq(tables.entityEnrichmentRequest.id, tables.job.key),
				)
				.where(
					and(
						eq(tables.job.kind, EntityTranslationJob.name),
						eq(tables.entityEnrichmentRequest.entityId, entityId),
					),
				),
		)
		.pipe(Effect.orDie);
	const input = {
		userId,
		entityId,
		language: "es",
		lane: "interactive",
		externalId: "record",
		providerId: provider.id,
		entitySchemaSlug: "record",
		entitySchemaPluginId: installed.pluginId,
	} satisfies RequestFillInput;
	return {
		input,
		resume,
		entered,
		requests,
		translations,
		registrationCalls,
		references: references.listReferences(installed.pluginId),
		dispatches: Effect.map(queued, (rows) => rows.map((row) => row.key)),
		priorities: Effect.map(queued, (rows) => rows.map((row) => row.priority)),
	};
});

layer(dependencies)((test) => {
	for (const retryOf of [undefined, "previous-request"]) {
		test.effect(
			`does not release or replace the winner when a ${retryOf ? "manual retry" : "same-ID caller"} loses admission`,
			() =>
				Effect.gen(function* () {
					const h = yield* harness({ interleave: true });
					const input = { ...h.input, ...(retryOf === undefined ? {} : { retryOf }) };
					const first = yield* Effect.forkChild(
						h.translations.requestFill({ ...input, ...(retryOf ? { refreshKey: "first" } : {}) }),
					);
					yield* Deferred.await(h.entered);
					expect(
						yield* h.translations.requestFill({
							...input,
							...(retryOf ? { refreshKey: "second" } : {}),
						}),
					).toBe(true);
					const [winner] = yield* h.dispatches;
					assert(winner);
					expect(yield* h.requests.get(winner)).toMatchObject({ state: "queued" });
					yield* Deferred.succeed(h.resume, undefined);
					expect(yield* Fiber.join(first)).toBe(false);
					expect(yield* h.dispatches).toEqual([winner]);
					expect(yield* h.references).toMatchObject([{ executionId: winner }]);
					expect(yield* h.references).toHaveLength(1);
					if (retryOf !== undefined) {
						const loser = h.registrationCalls[0];
						assert(loser);
						expect(yield* h.requests.get(loser)).toBeNull();
					}
				}),
			testTimeout,
		);
	}

	test.effect(
		"raises a queued translation to the lane of a later request",
		() =>
			Effect.gen(function* () {
				const h = yield* harness();
				expect(yield* h.translations.requestFill({ ...h.input, lane: "background" })).toBe(true);
				expect(yield* h.priorities).toEqual([2]);
				expect(yield* h.translations.requestFill(h.input)).toBe(false);
				expect(yield* h.priorities).toEqual([0]);
			}),
		testTimeout,
	);

	test.effect(
		"rolls back the immutable request and registration owner when admission fails after retention",
		() =>
			Effect.gen(function* () {
				const h = yield* harness({ failAfterRetain: true });
				assertExitFails(
					yield* Effect.exit(h.translations.requestFill(h.input)),
					new SandboxRunError({ kind: "infrastructure", message: "After retain failure" }),
				);
				const id = h.registrationCalls[0];
				assert(id);
				expect(yield* h.requests.get(id)).toBeNull();
				expect(yield* h.references).toEqual([]);
				expect(yield* h.dispatches).toEqual([]);
			}),
		testTimeout,
	);
});
