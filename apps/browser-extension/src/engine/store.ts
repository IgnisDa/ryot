import { Effect, Option, Schema, Semaphore } from "effect";

import type { StoredItem } from "./state";

export type StorageArea = {
	readonly clear: () => Promise<void>;
	readonly set: (key: string, value: unknown) => Promise<void>;
	/** Answers an object holding the value at `key`, if there is one. */
	readonly get: (key: string) => Promise<Readonly<Record<string, unknown>>>;
};

type StorageAreas = Record<StoredItem<unknown>["area"], StorageArea>;

const readItem = <A>(areas: StorageAreas, item: StoredItem<A>) =>
	Effect.promise(() => areas[item.area].get(item.key)).pipe(
		Effect.map((stored) => Schema.decodeUnknownOption(item.schema)(stored[item.key])),
		Effect.map(Option.getOrElse(() => item.initial)),
	);

const writeItem = <A>(areas: StorageAreas, item: StoredItem<A>, value: A) =>
	Schema.encodeEffect(item.schema)(value).pipe(
		Effect.orDie,
		Effect.flatMap((encoded) => Effect.promise(() => areas[item.area].set(item.key, encoded))),
	);

/** The extension's saved state. A value this release cannot read counts as missing. */
export const makeStore = (areas: StorageAreas) => {
	const lock = Semaphore.makeUnsafe(1);
	return {
		read: <A>(item: StoredItem<A>) => readItem(areas, item),
		write: <A>(item: StoredItem<A>, value: A) => lock.withPermit(writeItem(areas, item, value)),
		clear: lock.withPermit(
			Effect.promise(() => Promise.all([areas.local.clear(), areas.session.clear()])).pipe(
				Effect.asVoid,
			),
		),
		update: <A>(item: StoredItem<A>, change: (value: A) => A) =>
			lock.withPermit(
				Effect.gen(function* () {
					const value = change(yield* readItem(areas, item));
					yield* writeItem(areas, item, value);
					return value;
				}),
			),
	};
};
export type Store = ReturnType<typeof makeStore>;
