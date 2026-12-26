import { expect } from "bun:test";

import { layer } from "@voila.dev/effect-bun-test";
import { Effect, Option } from "effect";

import { AppConfig } from "#platform/config/service";
import { makeRequiredConfigLayer } from "#testing/effect";

layer(
	makeRequiredConfigLayer({
		SERVER_ASSISTANT_MODEL: "local",
		SERVER_ASSISTANT_BASE_URL: "http://localhost:11434/v1",
	}),
)((test) => {
	test.effect("loads an unauthenticated instance provider", () =>
		Effect.gen(function* () {
			const {
				server: { assistant },
			} = yield* AppConfig.make;
			expect(assistant.baseUrl).toEqual(Option.some("http://localhost:11434/v1"));
			expect(assistant.model).toEqual(Option.some("local"));
			expect(assistant.apiKey).toEqual(Option.none());
			expect(assistant.api).toBe("openai-compatible");
		}),
	);
});
for (const environment of [
	{ SERVER_ASSISTANT_BASE_URL: "https://provider.example/v1" },
	{ SERVER_ASSISTANT_MODEL: "remote" },
	{ SERVER_ASSISTANT_API_KEY: "orphan-secret" },
	{
		SERVER_ASSISTANT_API: "gemini",
		SERVER_ASSISTANT_MODEL: "remote",
		SERVER_ASSISTANT_BASE_URL: "https://provider.example",
	},
	{
		SERVER_ASSISTANT_MODEL: "remote",
		SERVER_ASSISTANT_BASE_URL: "https://user:secret@provider.example/v1",
	},
	{
		SERVER_ASSISTANT_MODEL: "remote",
		SERVER_ASSISTANT_BASE_URL: "https://provider.example/v1?key=secret",
	},
	{ SERVER_ASSISTANT_MODEL: "gpt-model", SERVER_ASSISTANT_BASE_URL: "https://api.openai.com/v1" },
]) {
	layer(makeRequiredConfigLayer(environment))((test) => {
		test.effect(
			"rejects incomplete, credential-bearing or mismatched instance provider configuration",
			() =>
				Effect.gen(function* () {
					const error = yield* Effect.flip(AppConfig.make);
					expect(error.message).toContain("SERVER_ASSISTANT_");
					expect(error.message).not.toContain("secret");
				}),
		);
	});
}
