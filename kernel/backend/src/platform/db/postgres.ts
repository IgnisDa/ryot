import { PgClient } from "@effect/sql-pg";
import { Duration, Effect, Layer } from "effect";

import { AppConfig } from "#platform/config/service";

/**
 * Session defaults of every application connection. Reporting days are stored as UTC midnight and
 * RyotQL date literals resolve in the session zone, so the zone is UTC whatever the server's default.
 * JIT compiles generated statements at a cost they never repay and can exhaust a memory-limited
 * server, so it is off.
 */
export const sessionParameters = { jit: "off", timezone: "UTC" };

const fixedConnections = 5;
const connectionsPerRun = 1;

export const databaseConnectionBudget = (slots: number) => ({
	sandboxState: slots * connectionsPerRun,
	sandboxDispatch: slots * connectionsPerRun,
	application: fixedConnections + slots * connectionsPerRun,
});

export const PgClientLive = Layer.unwrap(
	Effect.map(AppConfig, (config) =>
		PgClient.layer({
			url: config.database.url,
			startupParameters: sessionParameters,
			connectTimeout: Duration.millis(config.database.connectionTimeoutMs),
			maxConnections: databaseConnectionBudget(config.sandbox.plan.slots).application,
		}),
	),
);
