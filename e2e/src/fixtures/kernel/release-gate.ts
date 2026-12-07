import { startFakeHttpServerScoped } from "@ryot-app/testing/fake-http-server";
import { Deferred, Effect } from "effect";

const HOLD_MS = 1000;

export const startReleaseGates = Effect.gen(function* () {
	const gates = new Map<string, Deferred.Deferred<void>>();
	const gate = (key: string) => {
		const existing = gates.get(key);
		if (existing !== undefined) {
			return existing;
		}
		const created = Deferred.makeUnsafe<void>();
		gates.set(key, created);
		return created;
	};
	const server = yield* startFakeHttpServerScoped((url) =>
		Deferred.await(gate(url.pathname)).pipe(
			Effect.as(new Response("released")),
			Effect.timeoutOrElse({
				duration: HOLD_MS,
				orElse: () => Effect.succeed(new Response("held")),
			}),
		),
	);
	return {
		url: (key: string) => `${server.url}/${key}`,
		release: (key: string) => Deferred.succeed(gate(`/${key}`), undefined),
	};
});

export const releaseGateSource = (slug: string) => `
import { Effect, Schema } from "@ryot-app/plugin-kit/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";
export default defineOperation({ name: "Release gate", slug: ${JSON.stringify(slug)}, input: Schema.String, output: Schema.Boolean,
  run: (url, host) => Effect.map(host.httpCall("GET", url), (response) => ({ output: response.body === "released" })) });
`;
