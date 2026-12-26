import { expectTypeOf } from "bun:test";

import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import {
	defineProvider,
	defineProviderOperation,
	type ProviderResolveResult,
} from "@ryot-io/plugin-backend-sdk/provider";
import { Effect } from "@ryot-io/plugin-kit/effect";

import type { SandboxHostError } from "../src/wire.js";
import type { Equal } from "./type-assertions.js";

const identity = {
	slug: "typed.provider",
	entitySchema: "record",
	name: { key: "test.typed-provider" },
	information: { source: "Typed source" },
};

const resolve = defineProviderOperation("resolve", (input, host) => {
	true satisfies Equal<typeof input.value, string>;
	true satisfies Equal<keyof typeof host, keyof ScriptHost>;
	return host
		.getCachedValue(input.value)
		.pipe(
			Effect.flatMap((value) =>
				value === null
					? Effect.fail({ _tag: "MissingProviderValue" as const })
					: Effect.succeed({ externalId: input.value }),
			),
		);
});

const provider = defineProvider({
	...identity,
	operations: { resolve, details: () => Effect.die("unused") },
});

true satisfies Equal<
	Effect.Success<ReturnType<typeof provider.operations.resolve>>,
	ProviderResolveResult
>;
true satisfies Equal<
	Effect.Error<ReturnType<typeof provider.operations.resolve>>,
	SandboxHostError | { _tag: "MissingProviderValue" }
>;
true satisfies Equal<ProviderResolveResult["externalId"], null | string>;
expectTypeOf(provider.manifest.providerOperations).items.toEqualTypeOf<
	"search" | "assets" | "details" | "related" | "resolve" | "translate" | "search-options"
>();

defineProvider({
	...identity,
	// @ts-expect-error every provider defines details.
	operations: { resolve },
});

defineProvider({
	...identity,
	operations: {
		details: () => Effect.die("unused"),
		// @ts-expect-error provider operations must return Effect values.
		resolve: () => Promise.resolve({ externalId: null }),
	},
});
