import type { ScriptHost } from "@ryot-app/plugin-backend-sdk/core";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import {
	defineProvider,
	defineProviderOperation,
	type ProviderResolveResult,
} from "@ryot-app/plugin-backend-sdk/provider";

import type { SandboxHostError } from "../src/wire.js";
import type { Equal, Expect } from "./type-assertions.js";

const identity = {
	slug: "typed.provider",
	entitySchema: "record",
	name: { key: "test.typed-provider" },
	information: { source: "Typed source" },
};

const resolve = defineProviderOperation("resolve", (input, host) => {
	const inputType: Expect<Equal<typeof input.value, string>> = true;
	const hostType: Expect<Equal<keyof typeof host, keyof ScriptHost>> = true;
	void inputType;
	void hostType;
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

const resolveType: Expect<
	Equal<Effect.Success<ReturnType<typeof provider.operations.resolve>>, ProviderResolveResult>
> = true;
const failureType: Expect<
	Equal<
		Effect.Error<ReturnType<typeof provider.operations.resolve>>,
		SandboxHostError | { _tag: "MissingProviderValue" }
	>
> = true;
const externalIdType: Expect<Equal<ProviderResolveResult["externalId"], null | string>> = true;
const operationsType: Expect<
	Equal<
		(typeof provider.manifest.providerOperations)[number],
		"search" | "assets" | "details" | "related" | "resolve" | "translate" | "search-options"
	>
> = true;
void resolveType;
void failureType;
void externalIdType;
void operationsType;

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
