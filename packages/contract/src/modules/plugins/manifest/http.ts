import { Result, Schema, SchemaGetter } from "effect";

import { strictStruct } from "../../../schema/utils";
import { httpOriginPattern, httpRequestOrigin } from "../http-origins";
import { pluginManifestSlug, safePositiveInteger } from "./primitives";

const normalizeHttpOrigin = (value: string) => {
	const parsed = Result.try(() => new URL(value));
	if (Result.isFailure(parsed)) {
		return null;
	}
	const url = parsed.success;
	return url.href === `${url.origin}/` && !url.hostname.includes("*")
		? httpRequestOrigin(value)
		: null;
};

const httpOrigin = Schema.String.pipe(
	Schema.check(
		Schema.makeFilter((value) =>
			normalizeHttpOrigin(value) === null ? "Expected an HTTP(S) URL origin" : true,
		),
	),
	Schema.decode({
		decode: SchemaGetter.transform((value) => normalizeHttpOrigin(value) ?? value),
		encode: SchemaGetter.transform((value) => normalizeHttpOrigin(value) ?? value),
	}),
);

export const PluginHttpRateLimit = strictStruct({
	key: pluginManifestSlug,
	requests: safePositiveInteger,
	intervalMs: safePositiveInteger,
	origins: Schema.Array(httpOrigin).pipe(
		Schema.check(
			Schema.makeFilter((origins) =>
				origins.length > 0 ? true : "Expected at least one HTTP(S) URL origin",
			),
		),
	),
});

export type PluginHttpRateLimit = Schema.Schema.Type<typeof PluginHttpRateLimit>;

export const PluginHttpRateLimits = Schema.Array(PluginHttpRateLimit).pipe(
	Schema.check(
		Schema.makeFilter((declarations) => {
			const keys = declarations.map(({ key }) => key);
			const origins = declarations.flatMap((declaration) => declaration.origins);
			return new Set(keys).size === keys.length && new Set(origins).size === origins.length
				? true
				: "Expected unique HTTP rate limit keys and origins";
		}),
	),
);

const normalizeDeclaredHttpOrigin = (value: string) =>
	normalizeHttpOrigin(value) ?? httpOriginPattern(value);

const declaredHttpOrigin = Schema.String.pipe(
	Schema.check(
		Schema.makeFilter((value) =>
			normalizeDeclaredHttpOrigin(value) === null
				? "Expected an HTTP(S) URL origin, https://* for every HTTPS host, or one whose host starts with a single *. label followed by a domain"
				: true,
		),
	),
	Schema.decode({
		decode: SchemaGetter.transform((value) => normalizeDeclaredHttpOrigin(value) ?? value),
		encode: SchemaGetter.transform((value) => normalizeDeclaredHttpOrigin(value) ?? value),
	}),
);

/** The HTTP(S) origins a plugin's scripts call, besides the servers people enter in server URL fields. */
export const PluginHttpOrigins = Schema.Array(declaredHttpOrigin).pipe(
	Schema.check(
		Schema.makeFilter((origins) =>
			new Set(origins).size === origins.length ? true : "Expected unique HTTP(S) URL origins",
		),
	),
);
