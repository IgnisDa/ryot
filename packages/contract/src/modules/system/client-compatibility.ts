import { Effect, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import { ServerCompatibility } from "./contract";
import {
	compareVersions,
	formatVersion,
	parseVersion,
	type Version,
	versionCompatibility,
	WORKSPACE_VERSION,
} from "./version";

export const ClientCompatibility = Schema.Union([
	Schema.Struct({ code: Schema.Literal("compatible") }),
	Schema.Struct({ code: Schema.Literal("client-update-required") }),
	Schema.Struct({ release: Schema.String, code: Schema.Literal("server-update-required") }),
]);
export type ClientCompatibility = typeof ClientCompatibility.Type;

const compatible: ClientCompatibility = { code: "compatible" };

const isDevelopmentBuild = (version: Version) =>
	formatVersion(version) === WORKSPACE_VERSION ||
	(version.prerelease?.split(".").includes("develop") ?? false);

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
	if (clientVersion === undefined || isDevelopmentBuild(clientVersion)) {
		return compatible;
	}
	const minimum = parseVersion(server.minimumClientVersion);
	if (minimum !== undefined && compareVersions(clientVersion, minimum) < 0) {
		return { code: "client-update-required" };
	}
	const running = versionCompatibility(client, server.version);
	return running.code === "ryot-upgrade-required"
		? { release: running.release, code: "server-update-required" }
		: compatible;
};

/** Reads only the compatibility fields of `/system/config`, so any release's response decodes. */
export const readServerCompatibility = (apiBaseUrl: string) =>
	HttpClient.get(`${apiBaseUrl}/system/config`).pipe(
		Effect.flatMap(HttpClientResponse.filterStatusOk),
		Effect.flatMap(HttpClientResponse.schemaBodyJson(ServerCompatibility)),
	);
