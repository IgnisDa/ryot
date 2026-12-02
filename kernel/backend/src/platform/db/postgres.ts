import { PgClient } from "@effect/sql-pg";
import { Duration, Effect, Layer } from "effect";

import { AppConfig, databaseConnectionBudget } from "#platform/config/service";

/**
 * Session defaults of every application connection. Reporting days are stored as UTC midnight and
 * RyotQL date literals resolve in the session zone, so the zone is UTC whatever the server's default.
 * JIT compiles generated statements at a cost they never repay and can exhaust a memory-limited
 * server, so it is off.
 */
export const sessionParameters = { jit: "off", timezone: "UTC" };

export const PgClientLive = Layer.unwrap(
	Effect.map(AppConfig, (config) =>
		PgClient.layer({
			url: config.database.url,
			startupParameters: sessionParameters,
			maxConnections: databaseConnectionBudget(config).application,
			connectTimeout: Duration.millis(config.database.connectionTimeoutMs),
		}),
	),
);
