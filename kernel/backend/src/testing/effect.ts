import { BunCrypto } from "@effect/platform-bun";
import { slotPlan } from "@ryot-io/sandbox/host/host.test-support";
import type { SlotPlan } from "@ryot-io/sandbox/host/memory-plan";
import { derivedFake, partialFake } from "@ryot-io/testing/fakes";
import type { EffectPgDatabase } from "drizzle-orm/effect-postgres";
import { ConfigProvider, Context, Effect, Layer, Option, Redacted } from "effect";
import { Workflow } from "effect/workflow";
import {
	layerMemory as workflowEngineMemoryLayer,
	WorkflowEngine,
	WorkflowInstance,
} from "effect/workflow/WorkflowEngine";

import { AppConfig, type AppConfigValue } from "#platform/config/service";
import { mapDatabaseErrors } from "#platform/db/errors";
import {
	DatabaseSession,
	DatabaseSessionStateError,
	dieOnSessionState,
	userWriteLockStatement,
} from "#platform/db/session";
import { DeferredCompletions } from "#platform/jobs/completion";
import { UsageObserver } from "#platform/usage";
import { WorkflowAccounts } from "#platform/workflow/account";
import { testPgClientLayer } from "#testing/database";

export type MockOverrides<T> = T extends (...args: infer TArgs) => unknown
	? Omit<TArgs[0], "_tag">
	: never;

export const testExecutionId = (label: string) => `${label}-${crypto.randomUUID()}`;

export const databaseLayer = Layer.effect(DatabaseSession, DatabaseSession.make).pipe(
	Layer.provideMerge(testPgClientLayer()),
	Layer.provideMerge(BunCrypto.layerSecureRandom),
);

export const fakeDatabaseSession = (
	database: object,
	overrides: Partial<DatabaseSession["Service"]> = {},
): Layer.Layer<DatabaseSession> => {
	const executor = partialFake<EffectPgDatabase>(database);
	const transactionExecutor = Context.Reference<null | EffectPgDatabase>(
		"test/FakeDatabaseSessionTransaction",
		{ defaultValue: () => null },
	);
	const active = Effect.map(transactionExecutor, (current) => current !== null);
	const requireRoot = Effect.flatMap(active, (inTransaction) =>
		inTransaction
			? Effect.fail(new DatabaseSessionStateError({ reason: "transaction-already-active" }))
			: Effect.void,
	);
	const requireTransaction = Effect.flatMap(active, (inTransaction) =>
		inTransaction
			? Effect.void
			: Effect.fail(new DatabaseSessionStateError({ reason: "transaction-required" })),
	);
	const run: DatabaseSession["Service"]["run"] = (statement) =>
		Effect.flatMap(transactionExecutor, (current) =>
			mapDatabaseErrors(statement(current ?? executor)),
		);
	return Layer.mock(DatabaseSession)({
		run,
		requireRoot,
		requireTransaction,
		detached: (work) => work,
		isTransactionActive: active,
		acquireUserWriteLock: (userId) => Effect.asVoid(run(userWriteLockStatement(userId))),
		savepoint: (work) =>
			Effect.orDie(requireTransaction).pipe(
				Effect.andThen(mapDatabaseErrors(dieOnSessionState(work))),
			),
		transaction: (work) =>
			Effect.orDie(requireRoot).pipe(
				Effect.andThen(
					mapDatabaseErrors(
						dieOnSessionState(work).pipe(
							Effect.provideService(transactionExecutor, derivedFake(executor, {})),
						),
					),
				),
			),
		...overrides,
	});
};

export type WorkflowEngineOverrides = Omit<Partial<WorkflowEngine["Service"]>, "execute"> & {
	execute?: (
		...args: Parameters<WorkflowEngine["Service"]["execute"]>
	) => Effect.Effect<unknown, unknown>;
};

export const makeWorkflowEngine = (
	overrides: WorkflowEngineOverrides = {},
): WorkflowEngine["Service"] =>
	Object.assign(
		WorkflowEngine.of({
			poll: () => Effect.die("unused"),
			resume: () => Effect.die("unused"),
			execute: () => Effect.die("unused"),
			register: () => Effect.die("unused"),
			interrupt: () => Effect.die("unused"),
			deferredDone: () => Effect.die("unused"),
			scheduleClock: () => Effect.die("unused"),
			deferredResult: () => Effect.die("unused"),
			interruptUnsafe: () => Effect.die("unused"),
			activityExecute: () => Effect.die("unused"),
		}),
		overrides,
	);

// Account ownership needs the PostgreSQL engine; with the memory engine every execution is unowned.
export const workflowAccountsTestService = WorkflowAccounts.of({
	adopt: () => Effect.void,
	listActive: () => Effect.succeed([]),
});

export const workflowAccountsTestLayer = Layer.succeed(
	WorkflowAccounts,
	workflowAccountsTestService,
);

// Jobs complete workflow deferreds only through the PostgreSQL engine.
export const deferredCompletionsTestLayer = Layer.succeed(
	DeferredCompletions,
	DeferredCompletions.of({
		complete: () => Effect.die("Deferred completions need the PostgreSQL workflow engine"),
	}),
);

export const workflowEngineTestLayer = Layer.mergeAll(
	workflowEngineMemoryLayer,
	workflowAccountsTestLayer,
	deferredCompletionsTestLayer,
);

type ConfigLeafValue =
	SlotPlan | Option.Option<unknown> | ReadonlyArray<unknown> | Redacted.Redacted<unknown>;

type DeepPartial<T> = T extends ConfigLeafValue
	? T
	: T extends object
		? { [K in keyof T]?: DeepPartial<T[K]> }
		: T;

export const makeAppConfigLayer = (
	overrides?: DeepPartial<AppConfigValue>,
): Layer.Layer<AppConfig> => {
	const defaults = {
		port: 3000,
		nodeEnv: "test",
		timezone: "Etc/GMT",
		disableTelemetry: false,
		sandbox: { plan: slotPlan(1536) },
		frontendUrl: "http://localhost:3000",
		frontend: { oidcButtonLabel: Option.none() },
		umami: { hostUrl: Option.none(), websiteId: Option.none() },
		database: { connectionTimeoutMs: 10_000, url: Redacted.make("unused") },
		users: { disableLocalAuth: false, allowRegistration: true, demoAccountId: Option.none() },
		automations: {
			maxDepth: 8,
			maxRuns: 100,
			batchMaxItems: 200,
			retryWindowDays: 7,
			historyRetentionDays: 30,
		},
		fileStorage: {
			s3: Option.none(),
			localDir: "./storage",
			localTempDir: "./work",
			userQuotaBytes: Option.none(),
		},
		scheduler: {
			disableDispatchers: false,
			infrequentCronJobsSchedule: "0 0 * * *",
			frequentCronJobsSchedule: "every 5 minutes",
		},
		observability: {
			otlp: { headers: Option.none(), endpoint: Option.none() },
			logging: {
				level: "Info",
				file: { rotationSize: "10M", rotationInterval: "1d", path: "./logs/ryot.log" },
			},
		},
		server: {
			oidc: Option.none(),
			smtp: Option.none(),
			proKey: Option.none(),
			clientDir: "./client",
			deployment: "self-hosted",
			egressAllowedNetworks: [],
			disablePublications: false,
			disableNotifications: false,
			pluginsSystemDir: "./plugins",
			adminAccessToken: Redacted.make("test-admin-token"),
			proKeyVerificationUrl: "https://ryot.io/api/pro-key/verify",
			assistant: {
				imageInput: false,
				model: Option.none(),
				apiKey: Option.none(),
				baseUrl: Option.none(),
				api: "openai-compatible",
				contextWindow: Option.none(),
				maxOutputTokens: Option.none(),
			},
		},
	} satisfies AppConfigValue;
	return Layer.succeed(AppConfig, {
		...defaults,
		...overrides,
		umami: { ...defaults.umami, ...overrides?.umami },
		users: { ...defaults.users, ...overrides?.users },
		sandbox: { ...defaults.sandbox, ...overrides?.sandbox },
		database: { ...defaults.database, ...overrides?.database },
		frontend: { ...defaults.frontend, ...overrides?.frontend },
		scheduler: { ...defaults.scheduler, ...overrides?.scheduler },
		automations: { ...defaults.automations, ...overrides?.automations },
		fileStorage: { ...defaults.fileStorage, ...overrides?.fileStorage },
		server: {
			...defaults.server,
			...overrides?.server,
			assistant: { ...defaults.server.assistant, ...overrides?.server?.assistant },
		},
		observability: {
			...defaults.observability,
			...overrides?.observability,
			otlp: { ...defaults.observability.otlp, ...overrides?.observability?.otlp },
			logging: {
				...defaults.observability.logging,
				...overrides?.observability?.logging,
				file: {
					...defaults.observability.logging.file,
					...overrides?.observability?.logging?.file,
				},
			},
		},
	});
};

export const makeConfigProviderLayer = (values: Readonly<Record<string, unknown>> = {}) =>
	ConfigProvider.layer(ConfigProvider.fromUnknown(values));

export const makeRequiredConfigLayer = (values: Readonly<Record<string, unknown>> = {}) =>
	makeConfigProviderLayer({
		DATABASE_URL: "unused",
		SERVER_ADMIN_ACCESS_TOKEN: "unused",
		...values,
	});

export const makeWorkflowActivityEngine = (
	instance: WorkflowInstance["Service"],
	overrides: WorkflowEngineOverrides = {},
) => {
	const engine: WorkflowEngine["Service"] = makeWorkflowEngine({
		activityExecute: (activity) =>
			Effect.gen(function* () {
				const exit = yield* Effect.exit(
					activity.execute.pipe(
						Effect.provideService(WorkflowEngine, engine),
						Effect.provideService(WorkflowInstance, instance),
					),
				);

				return new Workflow.Complete({ exit });
			}),
		...overrides,
	});

	return engine;
};

export const uncountedUsageLayer = Layer.succeed(UsageObserver, {
	wrote: () => Effect.void,
	importEnded: () => Effect.void,
});
