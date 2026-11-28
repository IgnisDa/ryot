import { expect } from "bun:test";

import type { CurrentUserValue } from "@ryot-app/contract/auth-middleware";
import { SandboxRunError } from "@ryot-app/contract/errors";
import { dataJsonSourceReference } from "@ryot-app/contract/modules/imports/data-json";
import { ImportRunId, PluginId, SandboxScriptId } from "@ryot-app/contract/schema/brands";
import { UTC } from "@ryot-app/contract/schema/time-zone";
import { fixtureManifest } from "@ryot-app/contract/testing";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Exit, Layer } from "effect";
import { WorkflowEngine } from "effect/workflow/WorkflowEngine";

import { AuthRepository } from "#modules/accounts/auth/repository";
import { UploadIntentsService } from "#modules/assets/uploads/intents";
import {
	ImportSourceCatalog,
	type RegisteredImportSource,
} from "#modules/plugins/catalog/import-sources";
import { IngestionReadinessService } from "#modules/plugins/catalog/readiness-service";
import { PluginInstallationRepository } from "#modules/plugins/installations/repository";
import { DownloadTickets } from "#platform/storage/download-tickets";
import { makeWorkflowEngine } from "#testing/effect";

import { DataImportAdmission } from "./data-admission";
import { IngestionExecution } from "./execution-service";
import {
	ingestionTestDatabase,
	ingestionTestNow,
	ingestionTestRevision,
	ingestionTestRun,
	ingestionTestScope,
} from "./ingestion.test-support";
import { ImportsRepository } from "./repository";
import type { ImportSourceState } from "./runtime/source-state";
import { ImportSourceStateStore } from "./runtime/source-state-store";
import { ImportRunError } from "./runtime/workflow-errors";
import { ImportsService } from "./service";
import { ImportWorkflowPinning } from "./workflow-pinning";

const user: CurrentUserValue = {
	image: null,
	name: "User",
	email: "user@example.test",
	id: ingestionTestScope.userId,
	preferences: {
		weekStart: null,
		interfaceLocale: null,
		contentLanguage: null,
		reportingTimeZone: UTC,
		ratingScale: "hundred",
		disableIntegrations: false,
	},
};
const source: RegisteredImportSource = {
	slug: "fixture",
	pluginId: "plugin-1",
	pluginScope: "system",
	workflowSlug: "fixture",
	configSchema: { fields: {} },
	requiredPluginConfigKeys: [],
	configuredPluginConfigKeys: [],
	installationId: "installation-1",
	packageId: fixtureManifest().metadata.packageId,
	name: { key: "test.fixture", namespace: "plugin-1" },
	description: { key: "test.fixture", namespace: "plugin-1" },
	reference: { slug: "fixture", owner: { kind: "plugin", pluginId: PluginId.make("plugin-1") } },
	readinessMetadata: { scripts: [], workflows: [], oauthProviders: [], availableConfigKeys: [] },
	configContext: {
		kind: "revision",
		ownerUserId: null,
		configSchema: { fields: {} },
		pluginRevisionId: "revision-1",
		pluginConfigRevisionId: "config-1",
	},
	inputSchema: {
		unknownKeys: "strict",
		fields: {
			apiKey: {
				label: "Key",
				secret: true,
				type: "string",
				description: "Key",
				validation: { required: true },
			},
		},
	},
};
const script = {
	name: "Fixture",
	slug: "fixture",
	providerId: null,
	source: "source",
	compiledFormat: 1,
	contentHash: "hash",
	pluginId: "plugin-1",
	compiledCode: "compiled",
	pluginRevisionId: "revision-1",
	id: SandboxScriptId.make("script-1"),
	createdAt: new Date(ingestionTestNow),
	updatedAt: new Date(ingestionTestNow),
	metadata: { runtimeImports: [], kind: "workflow" as const },
};
const serviceCase = (
	mode: "success" | "not-ready" | "pin-failed" | "store-failed" | "dispatch-failed",
	userSettings: Record<string, string> = {},
	admission?: {
		readonly admissionKey: string;
		readonly existing: null | { readonly id: ImportRunId; readonly admitted: boolean };
	},
	reference = source.reference,
	invoke: (service: ImportsService["Service"]) => Effect.Effect<unknown, unknown> = (service) =>
		service.startImportRun(
			user,
			{ apiKey: "secret", source: reference },
			admission === undefined ? undefined : { admissionKey: admission.admissionKey },
		),
) =>
	Effect.gen(function* () {
		const events: string[] = [];
		const dispatched: unknown[] = [];
		const states: ImportSourceState[] = [];
		const summaries: unknown[] = [];
		const admissionKeys: Array<null | string> = [];
		const listed = {
			startedAt: null,
			finishedAt: null,
			inputSummary: {},
			source: "fixture",
			failureReason: null,
			status: "pending" as const,
			createdAt: ingestionTestNow,
			updatedAt: ingestionTestNow,
			id: ingestionTestScope.runId,
		};
		const dependencies = Layer.mergeAll(
			ingestionTestDatabase(),
			Layer.mock(AuthRepository)({}),
			Layer.mock(DownloadTickets)({}),
			Layer.mock(UploadIntentsService)({}),
			Layer.mock(DataImportAdmission)({}),
			Layer.mock(ImportsRepository)({
				getIngestionRunControl: () =>
					Effect.succeed(ingestionTestRun({ plan: null, pins: null, status: "pending" })),
				findRunByAdmissionKey: () =>
					Effect.sync(() => {
						events.push("find");
						return admission?.existing ?? null;
					}),
				pinIngestion: (input) =>
					Effect.sync(() => {
						events.push("pin-plan");
						expect(input.pins.executionId).toBe("run-1-import");
						return true;
					}),
				createManualRun: (input) =>
					Effect.sync(() => {
						events.push("create");
						summaries.push(input.inputSummary);
						admissionKeys.push(input.admissionKey);
						return listed;
					}),
			}),
			Layer.mock(ImportSourceCatalog)({ resolveForUser: () => Effect.succeed({ source, script }) }),
			Layer.mock(PluginInstallationRepository)({
				findUserSettingsForRevision: () =>
					Effect.succeed({
						userSettings,
						installationId: "installation-1",
						userSettingsSchema: {
							unknownKeys: "strict",
							fields: {
								timezone: {
									type: "string",
									defaultValue: "UTC",
									description: "Import timezone",
									label: { key: "test.timezone" },
								},
							},
						},
					}),
			}),
			Layer.mock(IngestionReadinessService)({
				evaluateImport: () =>
					Effect.succeed({
						source,
						script,
						pins: {
							scriptId: script.id,
							pluginRevisionId: "revision-1",
							pluginConfigRevisionId: "config-1",
						},
						readiness: {
							ready: mode !== "not-ready",
							plan: { operation: "fixture", selection: { parser: "file" } },
							blockReasons:
								mode === "not-ready" ? [{ key: "endpoint", code: "configuration-required" }] : [],
						},
					}),
			}),
			Layer.mock(ImportSourceStateStore)({
				store: (input) =>
					Effect.sync(() => {
						events.push("store");
						states.push(input.state);
					}).pipe(
						Effect.andThen(
							mode === "store-failed"
								? Effect.fail(new ImportRunError({ message: "storage unavailable" }))
								: Effect.void,
						),
					),
			}),
			Layer.mock(ImportWorkflowPinning)({
				preRegister: () =>
					Effect.sync(() => events.push("register")).pipe(
						Effect.andThen(
							mode === "pin-failed"
								? Effect.fail(
										new SandboxRunError({ kind: "script-failure", message: "pin changed" }),
									)
								: Effect.succeed({
										pluginRevision: ingestionTestRevision,
										registrationStatus: "registered" as const,
									}),
						),
					),
			}),
			Layer.mock(IngestionExecution)({
				abortAdmission: () =>
					Effect.sync(() => {
						events.push("abort");
						return true;
					}),
			}),
			Layer.succeed(
				WorkflowEngine,
				makeWorkflowEngine({
					execute: (_workflow, options) =>
						Effect.sync(() => {
							events.push("dispatch");
							dispatched.push(options);
						}).pipe(
							Effect.andThen(
								mode === "dispatch-failed" ? Effect.fail("dispatch unavailable") : Effect.void,
							),
						),
				}),
			),
		);
		const exit = yield* Effect.flatMap(ImportsService, invoke).pipe(
			Effect.exit,
			Effect.provideContext(
				yield* Layer.build(ImportsService.layer.pipe(Layer.provide(dependencies))),
			),
		);
		return { exit, events, states, summaries, dispatched, admissionKeys };
	});
it.effect(
	"stores admitted credentials before pinning the plan and dispatching opaque root input",
	() =>
		Effect.gen(function* () {
			const result = yield* serviceCase("success");
			expect(result.exit._tag).toBe("Success");
			expect(result.events).toEqual(["create", "register", "store", "pin-plan", "dispatch"]);
			expect(result.states[0]?.sourcePayload).toEqual({ apiKey: "secret" });
			expect(result.states[0]?.executionSettings.userSettings).toEqual({ timezone: "UTC" });
			expect(result.summaries).toEqual([{ source: "fixture" }]);
			expect(result.dispatched[0]).not.toHaveProperty("payload.sourcePayload");
			expect(result.dispatched[0]).not.toHaveProperty("payload.apiKey");
		}),
	testTimeout,
);
it.effect(
	"snapshots the current user timezone for each accepted import",
	() =>
		Effect.gen(function* () {
			const initial = yield* serviceCase("success", { timezone: "America/Los_Angeles" });
			const later = yield* serviceCase("success", { timezone: "Asia/Tokyo" });

			expect(initial.states[0]?.executionSettings.userSettings).toEqual({
				timezone: "America/Los_Angeles",
			});
			expect(later.states[0]?.executionSettings.userSettings).toEqual({ timezone: "Asia/Tokyo" });
		}),
	testTimeout,
);
it.effect(
	"keeps durable admitted input and pins when dispatch must be retried",
	() =>
		Effect.gen(function* () {
			const result = yield* serviceCase("dispatch-failed");
			expect(result.exit._tag).toBe("Success");
			expect(result.events).toEqual(["create", "register", "store", "pin-plan", "dispatch"]);
		}),
	testTimeout,
);
it.effect(
	"rolls back incomplete admission when pinning or durable storage fails",
	() =>
		Effect.gen(function* () {
			for (const mode of ["pin-failed", "store-failed"] as const) {
				const result = yield* serviceCase(mode);
				expect(result.exit._tag).toBe("Failure");
				expect(result.events.at(-1)).toBe("abort");
				expect(result.dispatched).toEqual([]);
			}
		}),
	testTimeout,
);
it.effect(
	"rejects missing readiness before creating an import",
	() =>
		Effect.gen(function* () {
			const result = yield* serviceCase("not-ready");
			expect(result.exit._tag).toBe("Failure");
			expect(result.events).toEqual([]);
		}),
	testTimeout,
);
it.effect(
	"returns the run its admission key admitted, whether or not the source is still ready",
	() =>
		Effect.gen(function* () {
			const id = ImportRunId.make("admitted-run");
			const result = yield* serviceCase(
				"not-ready",
				{},
				{ admissionKey: "part", existing: { id, admitted: true } },
			);
			expect(result.exit).toEqual(Exit.succeed({ id }));
			expect(result.events).toEqual(["find"]);
		}),
	testTimeout,
);
const admittedRunLookup = (
	existing: null | { readonly id: ImportRunId; readonly admitted: boolean },
) =>
	serviceCase("success", {}, { existing, admissionKey: "part" }, source.reference, (service) =>
		service.admittedRun(user, { source: "fixture", admissionKey: "part" }),
	);
it.effect(
	"names the run an admission key admitted and nothing for a key whose run never finished admission",
	() =>
		Effect.gen(function* () {
			const id = ImportRunId.make("admitted-run");
			expect((yield* admittedRunLookup({ id, admitted: true })).exit).toEqual(Exit.succeed(id));
			expect((yield* admittedRunLookup({ id, admitted: false })).exit).toEqual(Exit.succeed(null));
			expect((yield* admittedRunLookup(null)).exit).toEqual(Exit.succeed(null));
		}),
	testTimeout,
);
it.effect(
	"aborts the run its admission key started that never finished admission and admits the source again under that key",
	() =>
		Effect.gen(function* () {
			const result = yield* serviceCase(
				"success",
				{},
				{ admissionKey: "part", existing: { admitted: false, id: ImportRunId.make("abandoned") } },
			);
			expect(result.exit._tag).toBe("Success");
			expect(result.events).toEqual([
				"find",
				"abort",
				"create",
				"register",
				"store",
				"pin-plan",
				"dispatch",
			]);
			expect(result.admissionKeys).toEqual(["part"]);
		}),
	testTimeout,
);
it.effect(
	"refuses an admission key for a data-json submission, which its submission key identifies",
	() =>
		Effect.gen(function* () {
			const result = yield* serviceCase(
				"success",
				{},
				{ existing: null, admissionKey: "part" },
				dataJsonSourceReference,
			);
			expect(Exit.hasDies(result.exit)).toBe(true);
			expect(result.events).toEqual([]);
		}),
	testTimeout,
);
