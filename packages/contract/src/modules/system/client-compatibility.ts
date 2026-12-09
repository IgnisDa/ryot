import { Effect, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import {
	compareVersions,
	isDevelopVersion,
	isWorkspaceVersion,
	parseVersion,
	versionCompatibility,
} from "./version";

/**
 * The compatibility fields of `/system/config`, the only ones a client decodes before it knows the
 * server suits it. A server that doesn't report a minimum is still compared by its release.
 */
export const ServerCompatibility = Schema.Struct({
	version: Schema.String,
	minimumClientVersion: Schema.optionalKey(Schema.String),
});
export type ServerCompatibility = typeof ServerCompatibility.Type;

export const ClientCompatibility = Schema.Union([
	Schema.Struct({ code: Schema.Literal("compatible") }),
	Schema.Struct({ code: Schema.Literal("client-update-required") }),
	Schema.Struct({ release: Schema.String, code: Schema.Literal("server-update-required") }),
]);
export type ClientCompatibility = typeof ClientCompatibility.Type;

const compatible: ClientCompatibility = { code: "compatible" };

/**
 * Whether a client built as Ryot `client` can use a server: older than the server's minimum client
 * version needs an app update, newer than the server needs a server update. Checkout, develop and
 * unversioned client builds are never blocked.
 */
export const clientCompatibility = (
	client: string,
	server: ServerCompatibility,
): ClientCompatibility => {
	const clientVersion = parseVersion(client);
	if (
		clientVersion === undefined ||
		isWorkspaceVersion(clientVersion) ||
		isDevelopVersion(clientVersion)
	) {
		return compatible;
	}
	const minimum =
		server.minimumClientVersion === undefined
			? undefined
			: parseVersion(server.minimumClientVersion);
	if (minimum !== undefined && compareVersions(clientVersion, minimum) < 0) {
		return { code: "client-update-required" };
	}
	const running = versionCompatibility(client, server.version);
	return running.code === "ryot-upgrade-required"
		? { release: running.release, code: "server-update-required" }
		: compatible;
};

export const readServerCompatibility = (apiBaseUrl: string) =>
	HttpClient.get(`${apiBaseUrl}/system/config`).pipe(
		Effect.flatMap(HttpClientResponse.filterStatusOk),
		Effect.flatMap(HttpClientResponse.schemaBodyJson(ServerCompatibility)),
	);
