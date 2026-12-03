import { expect, it } from "bun:test";

import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineSandboxTestHost } from "@ryot-app/plugin-backend-sdk/testing";

import provider from "../../providers/pokemon/pokeapi/provider.sandbox";
import { loadJson } from "./pokeapi";

it("maps invalid PokeAPI JSON to a typed failure", () => {
	const host = defineSandboxTestHost(provider.manifest, {
		httpCall: () => Effect.succeed({ body: "{", status: 200, headers: {} }),
	});
	return expect(
		Effect.runPromise(loadJson(host, "https://pokeapi.co/broken")),
	).rejects.toMatchObject({
		_tag: "PokeApiError",
		message: "PokeAPI returned invalid JSON: https://pokeapi.co/broken",
	});
});
