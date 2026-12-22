import { Context, Effect, Layer, Option, Schema, Semaphore } from "effect";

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
export class Store extends Context.Service<
	Store,
	{
		readonly clear: Effect.Effect<void>;
		readonly read: <A>(item: StoredItem<A>) => Effect.Effect<A>;
		readonly write: <A>(item: StoredItem<A>, value: A) => Effect.Effect<void>;
		readonly update: <A>(item: StoredItem<A>, change: (value: A) => A) => Effect.Effect<A>;
	}
>()("@ryot-io/browser-extension/engine/store") {
	static readonly layer = (areas: StorageAreas) =>
		Layer.sync(Store, () => {
			const lock = Semaphore.makeUnsafe(1);
			return {
				read: (item) => readItem(areas, item),
				write: (item, value) => lock.withPermit(writeItem(areas, item, value)),
				clear: lock.withPermit(
					Effect.promise(() => Promise.all([areas.local.clear(), areas.session.clear()])),
				),
				update: (item, change) =>
					lock.withPermit(
						Effect.gen(function* () {
							const value = change(yield* readItem(areas, item));
							yield* writeItem(areas, item, value);
							return value;
						}),
					),
			};
		});
}
