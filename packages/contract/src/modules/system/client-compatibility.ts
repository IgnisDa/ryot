import { Effect, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import {
	compareVersions,
	formatVersion,
	isDevelopVersion,
	isWorkspaceVersion,
	parseVersion,
	type Version,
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

// Client-facing API only ships in minor releases, so a client needs its minor on the server.
const minorRelease = ({ major, minor }: Version): Version => ({
	major,
	minor,
	patch: 0,
	prerelease: undefined,
});

/**
 * Whether a client built as Ryot `client` can use a server: older than the server's minimum client
 * version needs an app update; a newer major or minor than the server's needs a server update of at
 * least that minor, whatever the patch or prerelease. Checkout, develop and unversioned client builds
 * are never blocked, and a server that runs as a checkout or doesn't know its release accepts all.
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
	const serverVersion = parseVersion(server.version);
	if (serverVersion === undefined || isWorkspaceVersion(serverVersion)) {
		return compatible;
	}
	const needed = minorRelease(clientVersion);
	return compareVersions(needed, minorRelease(serverVersion)) > 0
		? { code: "server-update-required", release: formatVersion(needed) }
		: compatible;
};

export const readServerCompatibility = (apiBaseUrl: string) =>
	HttpClient.get(`${apiBaseUrl}/system/config`).pipe(
		Effect.flatMap(HttpClientResponse.filterStatusOk),
		Effect.flatMap(HttpClientResponse.schemaBodyJson(ServerCompatibility)),
	);
