import { Effect, Result, Schema, SchemaTransformation } from "effect";

export type ServerMode = "cloud" | "self-hosted";

const ServerOriginString = Schema.Trim.pipe(
	Schema.check(
		Schema.makeFilter((value) => {
			try {
				const url = new URL(value);
				return (url.protocol === "http:" || url.protocol === "https:") &&
					url.hostname &&
					!url.username &&
					!url.password &&
					url.pathname === "/" &&
					!url.search &&
					!url.hash
					? true
					: "must be an absolute HTTP or HTTPS origin";
			} catch {
				return "must be an absolute HTTP or HTTPS origin";
			}
		}),
	),
);

export const ServerOrigin = ServerOriginString.pipe(
	Schema.decodeTo(
		Schema.String,
		SchemaTransformation.transform({
			encode: (value) => value,
			decode: (value) => new URL(value).origin,
		}),
	),
	Schema.brand("ServerOrigin"),
);

export type ServerOrigin = typeof ServerOrigin.Type;

export const decodeServerOrigin = Schema.decodeUnknownEffect(ServerOrigin);
export const browserServerOrigin = Effect.suspend(() =>
	decodeServerOrigin(window.location.origin),
).pipe(Effect.orDie);
export const CLOUD_ORIGIN = ServerOrigin.make("https://app.ryot.io");

type ServerOriginResult =
	| { readonly ok: true; readonly origin: ServerOrigin }
	| { readonly ok: false; readonly reason: "invalid-server-origin" };

export const normalizeServerOrigin = (value: string) => value.trim().replace(/\/+$/, "");

export const serverApiUrl = (origin: ServerOrigin) => `${origin}/api`;

export const resolveApiUrl = (origin: ServerOrigin, value: string) =>
	new URL(value.replace(/^\/+/, ""), `${serverApiUrl(origin)}/`).toString();

const SelectedServerOrigin = ServerOrigin.pipe(
	Schema.check(
		Schema.makeFilter((origin) => origin.startsWith("https://") || "must be an HTTPS origin"),
	),
);

export const parseServerSelection = (value: string): ServerOriginResult =>
	Result.match(Schema.decodeResult(SelectedServerOrigin)(value), {
		onSuccess: (origin) => ({ origin, ok: true }),
		onFailure: () => ({ ok: false, reason: "invalid-server-origin" }),
	});

const withScheme = (address: string) => {
	const trimmed = address.trim();
	return trimmed.includes("://") ? trimmed : `https://${trimmed}`;
};

export const resolveServerOrigin = (mode: ServerMode, value: string): ServerOriginResult =>
	parseServerSelection(mode === "cloud" ? CLOUD_ORIGIN : withScheme(value));
