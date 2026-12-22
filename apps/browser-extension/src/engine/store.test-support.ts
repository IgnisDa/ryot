import { Effect, Layer } from "effect";

import type { StorageArea } from "./store";

export const memoryArea = (): StorageArea => {
	const values = new Map<string, unknown>();
	return {
		clear: () => {
			values.clear();
			return Promise.resolve();
		},
		get: (key) => Promise.resolve({ [key]: structuredClone(values.get(key)) }),
		set: (key, value) => {
			values.set(key, structuredClone(value));
			return Promise.resolve();
		},
	};
};

export const runningIn =
	<Provided>(layer: Layer.Layer<Provided>) =>
	<A, E, R>(program: Effect.Effect<A, E, R>) =>
		Effect.scoped(
			Effect.gen(function* () {
				return yield* Effect.provideContext(program, yield* Layer.build(layer));
			}),
		);
