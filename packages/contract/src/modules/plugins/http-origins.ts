import { Result } from "effect";

import type { AppPropertyDefinition, AppSchema } from "../../schema/property-schema";

/**
 * The origin a request to `url` reaches, or `null` when it is not an HTTP(S) URL. The URL parser
 * lowercases hosts, drops default ports and canonicalizes IP literals; a fully qualified name's
 * trailing dot reaches the same host, so it is dropped too.
 */
export const httpRequestOrigin = (url: string): null | string => {
	const parsed = Result.try(() => new URL(url));
	if (Result.isFailure(parsed)) {
		return null;
	}
	const target = parsed.success;
	if (target.protocol !== "http:" && target.protocol !== "https:") {
		return null;
	}
	const hostname = target.hostname.replace(/\.+$/, "");
	if (hostname === "") {
		return null;
	}
	target.hostname = hostname;
	return target.origin;
};

export const isServerUrlProperty = (property: AppPropertyDefinition<unknown>) =>
	property.type === "string" && property.format?.kind === "server-url";

/** The keys of a schema's server URL fields: addresses of servers the person enters themselves. */
export const serverUrlFieldKeys = (schema: AppSchema<unknown>) =>
	Object.entries(schema.fields).flatMap(([key, property]) =>
		isServerUrlProperty(property) ? [key] : [],
	);

/** The origins of the server URLs that `settings` holds in the fields `keys` names. */
export const serverUrlOrigins = (
	keys: ReadonlyArray<string>,
	settings: Readonly<Record<string, unknown>>,
) =>
	keys.flatMap((key) => {
		const value = settings[key];
		const origin = typeof value === "string" ? httpRequestOrigin(value.trim()) : null;
		return origin === null ? [] : [origin];
	});
