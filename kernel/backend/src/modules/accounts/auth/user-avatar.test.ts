import { expect } from "bun:test";

import { AvatarsGroup } from "@ryot-io/contract/modules/account/contract";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { HttpApi, HttpApiBuilder } from "effect/http-api";

import { AvatarsRoutesLive } from "./user-avatar";

const seed = "3f2b7f0e-6a55-4d0c-9a5e-0c8f1d2a4b6c";
const otherSeed = "8c1d2e3f-1b2c-4d5e-8f90-a1b2c3d4e5f6";

it.effect("serves the same picture for a seed forever, without a session", () =>
	Effect.acquireUseRelease(
		Effect.sync(() =>
			HttpRouter.toWebHandler(
				HttpApiBuilder.layer(HttpApi.make("ryot").add(AvatarsGroup)).pipe(
					Layer.provide(Layer.merge(AvatarsRoutesLive, HttpServer.layerServices)),
				),
				{ disableLogger: true },
			),
		),
		({ handler }) => {
			const request = (path: string) =>
				Effect.promise(() => handler(new Request(`http://server.test/avatars/${path}`)));
			return Effect.gen(function* () {
				const picture = yield* request(seed);
				expect(picture.headers.get("content-type")).toStartWith("image/svg+xml");
				expect(picture.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
				const drawn = yield* Effect.promise(() => picture.text());
				expect(drawn).toStartWith("<svg");
				const again = yield* request(seed);
				expect(yield* Effect.promise(() => again.text())).toBe(drawn);
				const other = yield* request(otherSeed);
				expect(yield* Effect.promise(() => other.text())).not.toBe(drawn);
				expect((yield* request("not-a-seed")).status).toBe(400);
			});
		},
		({ dispose }) => Effect.promise(() => dispose()),
	),
);
