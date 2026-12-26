import { expect } from "bun:test";

import { BunServices } from "@effect/platform-bun";
import * as BunHttpPlatform from "@effect/platform-bun/BunHttpPlatform";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, FileSystem, Layer } from "effect";
import { HttpEffect } from "effect/http";

import { makeClientFiles } from "./client-files";

const PlatformLive = Layer.merge(BunServices.layer, BunHttpPlatform.layer);

layer(PlatformLive)("client files", (it) => {
	it.effect(
		"serves the client from its compressed copies, sends pages to the app and refuses missing files",
		() =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const root = yield* fs.makeTempDirectoryScoped();
				yield* fs.makeDirectory(`${root}/assets`);
				yield* fs.writeFileString(`${root}/index.html`, "app");
				yield* fs.writeFileString(`${root}/favicon.png`, "icon");
				yield* fs.writeFileString(`${root}/assets/index-1.js`, "plain");
				yield* fs.writeFileString(`${root}/assets/index-1.js.br`, "brotli");
				yield* fs.writeFileString(`${root}/assets/index-1.js.gz`, "gzip");
				const serve = yield* makeClientFiles(root);
				const request = Effect.fnUntraced(function* (
					path: string,
					headers: Record<string, string> = {},
				) {
					const response = yield* Effect.promise(() =>
						HttpEffect.toWebHandler(serve(path))(
							new Request(`http://server.test${path}`, { headers }),
						),
					);
					return {
						status: response.status,
						type: response.headers.get("content-type"),
						cache: response.headers.get("cache-control"),
						encoding: response.headers.get("content-encoding"),
						body: yield* Effect.promise(() => response.text()),
					};
				});

				const script = {
					status: 200,
					type: "text/javascript; charset=utf-8",
					cache: "public, max-age=31536000, immutable",
				};
				expect(yield* request("/assets/index-1.js", { "accept-encoding": "gzip, br" })).toEqual({
					...script,
					body: "brotli",
					encoding: "br",
				});
				expect(yield* request("/assets/index-1.js", { "accept-encoding": "gzip, br;q=0" })).toEqual(
					{ ...script, body: "gzip", encoding: "gzip" },
				);
				expect(yield* request("/assets/index-1.js")).toEqual({
					...script,
					body: "plain",
					encoding: null,
				});

				const page = { body: "app", status: 200, cache: "no-cache" };
				expect(yield* request("/")).toMatchObject(page);
				expect(yield* request("/e/some-title")).toMatchObject(page);
				expect(yield* request("/p/v1.2", { accept: "text/html,*/*" })).toMatchObject(page);
				expect(yield* request("/favicon.png")).toMatchObject({ body: "icon", cache: "no-cache" });

				expect(yield* request("/assets/index-0.js")).toMatchObject({ body: "", status: 404 });
				expect(yield* request("/robots.txt")).toMatchObject({ body: "", status: 404 });
			}),
		testTimeout,
	);
});
