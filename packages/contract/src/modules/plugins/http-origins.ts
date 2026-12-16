import { Result } from "effect";

import type { AppPropertyDefinition, PropertySchema } from "../../schema/property-schema";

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

/** The origin that allows every HTTPS host, for a plugin that follows addresses a source hands it. */
export const ANY_HTTPS_ORIGIN = "https://*";

/**
 * The canonical form of a wildcard origin such as `https://*.cdn.example.com`, or `null` when `value`
 * is not one. The wildcard stands for exactly one leading label, and a domain of at least two labels
 * must follow it; `https://*` alone stands for every HTTPS host.
 */
export const httpOriginPattern = (value: string): null | string => {
	if (!value.includes("*")) {
		return null;
	}
	if (value === ANY_HTTPS_ORIGIN) {
		return ANY_HTTPS_ORIGIN;
	}
	const parsed = Result.try(() => new URL(value));
	if (Result.isFailure(parsed)) {
		return null;
	}
	const url = parsed.success;
	if (url.href !== `${url.origin}/` || (url.protocol !== "http:" && url.protocol !== "https:")) {
		return null;
	}
	const hostname = url.hostname.replace(/\.+$/, "");
	if (!hostname.startsWith("*.")) {
		return null;
	}
	const domain = hostname.slice(2);
	const labels = domain.split(".");
	if (
		labels.length < 2 ||
		labels.some((label) => label === "" || label.includes("*")) ||
		/^\d+$/.test(labels.at(-1) ?? "")
	) {
		return null;
	}
	return `${url.protocol}//*.${domain}${url.port === "" ? "" : `:${url.port}`}`;
};

/** Whether a declared origin or wildcard origin allows requests to `origin`. */
export const httpOriginAllows = (declared: string, origin: string) => {
	if (declared === ANY_HTTPS_ORIGIN) {
		return origin.startsWith("https://");
	}
	const wildcard = declared.indexOf("://*.");
	if (wildcard === -1) {
		return declared === origin;
	}
	const prefix = declared.slice(0, wildcard + 3);
	const domain = declared.slice(wildcard + 5);
	if (!origin.startsWith(prefix) || !origin.endsWith(`.${domain}`)) {
		return false;
	}
	const label = origin.slice(prefix.length, origin.length - domain.length - 1);
	return label !== "" && !label.includes(".") && !label.includes(":");
};

export const isServerUrlProperty = (property: AppPropertyDefinition<unknown>) =>
	property.type === "string" && property.format?.kind === "server-url";

/** The keys of a schema's server URL fields: addresses of servers the person enters themselves. */
export const serverUrlFieldKeys = (schema: PropertySchema<unknown>) =>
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
