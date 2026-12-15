import { PgClient } from "@effect/sql-pg";
import { sandboxSubjectUserId } from "@ryot-io/contract/modules/scripts/schemas";
import { isSandboxHostCapability } from "@ryot-io/contract/modules/scripts/wire";
import { bindSandboxHostFunctions } from "@ryot-io/sandbox/host/bridge-adapter";
import { SandboxHostCallScope, SandboxHostConfig } from "@ryot-io/sandbox/host/config";
import { SandboxHostFunctions } from "@ryot-io/sandbox/host/host-functions";
import {
	type BoundHostFunction,
	sandboxHostFailure,
	type SandboxRunInput,
} from "@ryot-io/sandbox/host/invocation";
import { SandboxStateStore, SandboxStateStoreUnavailable } from "@ryot-io/sandbox/host/state-store";
import { and, eq, inArray, sql } from "drizzle-orm";
import { Clock, Effect, Layer, Pool } from "effect";
import { Reactivity } from "effect/reactivity";

import { RunUserPlugins, runUserPlugins } from "#modules/definitions/catalog";
import { AppConfig } from "#platform/config/service";
import { databaseConnectionBudget, sessionParameters } from "#platform/db/postgres";
import { DatabaseConnectionLimit, DatabaseSession } from "#platform/db/session";
import { CurrentJobId } from "#platform/jobs/worker";
import { ServerRun } from "#platform/server-run";
import { transientValue } from "#schema/tables/transient-values";

import { dryRunCapabilityRefusal, isSandboxCapabilityAllowed } from "../authorization/capabilities";
import { decodeScriptExecutionPrincipal } from "../authorization/principal";
import { ScriptHostImplementations } from "./host-implementations";

export const SandboxHostConfigLive = Layer.effect(
	SandboxHostConfig,
	Effect.gen(function* () {
		const config = yield* AppConfig;
		const serverRun = yield* ServerRun;
		return {
			runId: serverRun.id,
			plan: config.sandbox.plan,
			tempDirectory: config.fileStorage.localTempDir,
			allowMissingLandlock: config.sandbox.allowMissingLandlock,
		};
	}),
);

const dedicatedConnections = Effect.fnUntraced(function* (
	pool: keyof ReturnType<typeof databaseConnectionBudget>,
) {
	const config = yield* AppConfig;
	const reactivity = yield* Reactivity.make;
	return yield* Pool.makeWithTTL({
		min: 0,
		timeToLive: "60 seconds",
		max: databaseConnectionBudget(config.sandbox.plan.slots)[pool],
		acquire: PgClient.makeClient({
			url: config.database.url,
			startupParameters: sessionParameters,
			connectTimeout: config.database.connectionTimeoutMs,
		}).pipe(Effect.provideService(Reactivity.Reactivity, reactivity)),
	});
});

export const SandboxHostCallScopeLive = Layer.effect(
	SandboxHostCallScope,
	Effect.gen(function* () {
		const database = yield* dedicatedConnections("sandboxDispatch");
		return {
			bound: <A, E, R>(effect: Effect.Effect<A, E, R>) =>
				effect.pipe(Effect.provideService(DatabaseConnectionLimit, database)),
		};
	}),
);

const lockKey = (key: string) => sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`;

const unavailable = <A, E>(effect: Effect.Effect<A, E>) =>
	effect.pipe(
		Effect.tapCause((cause) => Effect.logWarning("Sandbox state store failed", cause)),
		Effect.mapError(() => new SandboxStateStoreUnavailable()),
	);

export const SandboxStateStoreLive = Layer.effect(
	SandboxStateStore,
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		// Crash and recovery protection gates every sandbox run, so it must not wait behind application statements.
		const connections = yield* dedicatedConnections("sandboxState");
		const own = <A, E>(work: Effect.Effect<A, E>) =>
			session.detached(work.pipe(Effect.provideService(DatabaseConnectionLimit, connections)));
		const load = (keys: ReadonlyArray<string>) =>
			session.run((db) =>
				db
					.select({ key: transientValue.key, value: transientValue.value })
					.from(transientValue)
					.where(
						and(
							inArray(transientValue.key, [...keys]),
							sql`(${transientValue.expiresAt} is null or ${transientValue.expiresAt} > now())`,
						),
					),
			);
		return {
			read: (keys) =>
				own(load(keys)).pipe(
					Effect.map((rows) => new Map(rows.map(({ key, value }) => [key, value]))),
					unavailable,
				),
			update: (keys, apply) =>
				own(
					session.transaction(
						Effect.gen(function* () {
							for (const key of [...keys].sort()) {
								yield* session.run((db) => db.execute(lockKey(key)));
							}
							const current = new Map((yield* load(keys)).map(({ key, value }) => [key, value]));
							const { result, writes } = apply(current, yield* Clock.currentTimeMillis);
							for (const [key, write] of writes) {
								if (write === null) {
									yield* session.run((db) =>
										db.delete(transientValue).where(eq(transientValue.key, key)),
									);
								} else {
									const expiresAt =
										write.ttlMs === undefined
											? null
											: sql`now() + ${write.ttlMs} * interval '1 millisecond'`;
									yield* session.run((db) =>
										db
											.insert(transientValue)
											.values({ key, expiresAt, value: write.value })
											.onConflictDoUpdate({
												target: transientValue.key,
												set: { expiresAt, value: write.value },
											}),
									);
								}
							}
							return result;
						}),
					),
				).pipe(unavailable),
		};
	}),
);

export const SandboxHostFunctionsLive = Layer.effect(
	SandboxHostFunctions,
	Effect.gen(function* () {
		const { runtime, additional } = yield* ScriptHostImplementations;
		const implementations = { ...runtime, ...additional };
		const bind = Effect.fn("SandboxHostFunctions.bind")(function* (input: SandboxRunInput) {
			const principal = yield* decodeScriptExecutionPrincipal(input.principal);
			const scriptInput = { ...input, principal };
			const jobId = yield* CurrentJobId;
			const userId = sandboxSubjectUserId(principal.subject);
			const plugins = userId === null ? null : runUserPlugins(userId);
			return Object.fromEntries(
				Object.entries(bindSandboxHostFunctions(implementations, scriptInput)).flatMap(
					([capability, bound]): Array<[string, BoundHostFunction]> => {
						if (!isSandboxHostCapability(capability)) {
							return [];
						}
						// A dry run's refusal names the dry run, so its script sees why the call failed.
						const refusal = dryRunCapabilityRefusal(scriptInput, capability);
						if (refusal !== undefined) {
							return [
								[
									capability,
									() =>
										sandboxHostFailure(refusal, {
											operation: capability,
											code: "unavailable-operation",
										}),
								],
							];
						}
						if (!isSandboxCapabilityAllowed(scriptInput, capability)) {
							return [];
						}
						return [
							[
								capability,
								// Host calls run on the resident sidecar's fibers, which keep the caller's job and run catalog.
								(args) =>
									bound(args).pipe(
										Effect.provideService(CurrentJobId, jobId),
										Effect.provideService(RunUserPlugins, plugins),
									),
							],
						];
					},
				),
			);
		});
		return { bind };
	}),
);
