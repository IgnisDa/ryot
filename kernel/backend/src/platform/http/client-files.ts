import { Effect, FileSystem } from "effect";
import {
	type HttpServerError,
	HttpServerRequest,
	HttpServerResponse,
	HttpStaticServer,
} from "effect/http";

/** Copies the image build writes beside each compressible file in `assets`, best first. */
const encodings = [
	{ encoding: "br", extension: ".br" },
	{ extension: ".gz", encoding: "gzip" },
] as const;

const contentTypes: Readonly<Record<string, string>> = {
	wasm: "application/wasm",
	css: "text/css; charset=utf-8",
	svg: "image/svg+xml; charset=utf-8",
	js: "text/javascript; charset=utf-8",
};

const acceptsEncoding = (header: string | undefined, encoding: string) =>
	(header ?? "").split(",").some((member) => {
		const [name, quality] = member.toLowerCase().split(";");
		return name?.trim() === encoding && !/^\s*q=0(\.0*)?\s*$/.test(quality ?? "");
	});

const isAsset = (pathname: string) => pathname.startsWith("/assets/");

/** Browsers ask for HTML when they open an address, and not when they load a file for a page. */
const isPage = (request: HttpServerRequest.HttpServerRequest, pathname: string) =>
	!/\.\w+$/.test(pathname) || (request.headers["accept"] ?? "").includes("text/html");

const orNotFound = (error: HttpServerError.HttpServerError) =>
	error.reason._tag === "RouteNotFound"
		? Effect.succeed(HttpServerResponse.empty({ status: 404 }))
		: Effect.fail(error);

/**
 * Serves the built web client. Files in `assets` carry their content hash in the name, so they never
 * change. Every page of the app gets `index.html`, which is always checked again so that an update
 * reaches people at once. A missing file is a 404.
 */
export const makeClientFiles = Effect.fn("makeClientFiles")(function* (root: string) {
	const fs = yield* FileSystem.FileSystem;
	const files = yield* HttpStaticServer.make({ root, index: undefined });
	const file = (request: HttpServerRequest.HttpServerRequest, url: string) =>
		files.pipe(Effect.provideService(HttpServerRequest.HttpServerRequest, request.modify({ url })));

	const encodedCopy = Effect.fnUntraced(function* (
		request: HttpServerRequest.HttpServerRequest,
		pathname: string,
	) {
		for (const { encoding, extension } of encodings) {
			if (
				acceptsEncoding(request.headers["accept-encoding"], encoding) &&
				(yield* fs.exists(`${root}${pathname}${extension}`))
			) {
				return { encoding, pathname: `${pathname}${extension}` };
			}
		}
		return undefined;
	});

	const asset = Effect.fnUntraced(function* (
		request: HttpServerRequest.HttpServerRequest,
		pathname: string,
	) {
		const contentType = contentTypes[pathname.slice(pathname.lastIndexOf(".") + 1)];
		const copy = contentType === undefined ? undefined : yield* encodedCopy(request, pathname);
		const response = yield* file(request, copy?.pathname ?? pathname);
		return HttpServerResponse.setHeaders(response, {
			"cache-control": "public, max-age=31536000, immutable",
			...(contentType === undefined ? {} : { vary: "Accept-Encoding" }),
			...(copy === undefined || contentType === undefined
				? {}
				: { "content-type": contentType, "content-encoding": copy.encoding }),
		});
	});

	return Effect.fn("serveClientFile")(function* (pathname: string) {
		const request = yield* HttpServerRequest.HttpServerRequest;
		if (isAsset(pathname)) {
			return yield* asset(request, pathname).pipe(Effect.catchTag("HttpServerError", orNotFound));
		}
		const found = yield* file(request, pathname).pipe(
			Effect.catchTag("HttpServerError", orNotFound),
		);
		if (found.status !== 404) {
			return HttpServerResponse.setHeader(found, "cache-control", "no-cache");
		}
		return isPage(request, pathname)
			? HttpServerResponse.text(yield* fs.readFileString(`${root}/index.html`), {
					contentType: "text/html; charset=utf-8",
					headers: { "cache-control": "no-cache" },
				})
			: found;
	});
});
