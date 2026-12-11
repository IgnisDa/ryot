import type { PluginId } from "@ryot-io/contract/schema/brands";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useCallback, useEffect, useEffectEvent, useState } from "react";

import { useRyot } from "./provider";

export type DeviceStorageState<A> =
	| { readonly status: "loading" }
	| {
			readonly value: A | null;
			readonly status: "ready";
			readonly remove: () => Promise<void>;
			readonly set: (value: A) => Promise<void>;
	  };

export const useDeviceStorage = <A>(options: {
	readonly key: string;
	readonly pluginId: PluginId;
	readonly schema: Schema.Codec<A, JsonValue>;
}): DeviceStorageState<A> => {
	const client = useRyot();
	const { key, schema, pluginId } = options;
	const identity = JSON.stringify([pluginId, key]);
	const [stored, setStored] = useState<{ readonly value: A | null; readonly identity: string }>();
	const decode = useEffectEvent((value: null | JsonValue) =>
		value === null ? null : Option.getOrNull(Schema.decodeOption(schema)(value)),
	);
	useEffect(() => {
		const fiber = Effect.runFork(
			client.deviceStorage.get(pluginId, key).pipe(
				Effect.map(decode),
				Effect.orElseSucceed(() => null),
				Effect.tap((value) =>
					Effect.sync(() => {
						setStored((current) =>
							current?.identity === identity ? current : { value, identity },
						);
					}),
				),
			),
		);
		return () => {
			Effect.runFork(Fiber.interrupt(fiber));
		};
	}, [client, identity, key, pluginId]);
	const previous = stored?.identity === identity ? stored : undefined;
	const set = useCallback(
		(value: A) => {
			const optimistic = { value, identity };
			return Effect.runPromise(
				Schema.encodeEffect(schema)(value).pipe(
					Effect.tap(() => Effect.sync(() => setStored(optimistic))),
					Effect.flatMap((encoded) => client.deviceStorage.set(pluginId, key, encoded)),
					Effect.tapError(() =>
						Effect.sync(() =>
							setStored((current) => (current === optimistic ? previous : current)),
						),
					),
				),
			);
		},
		[client, identity, key, pluginId, previous, schema],
	);
	const remove = useCallback(() => {
		setStored({ identity, value: null });
		return Effect.runPromise(client.deviceStorage.remove(pluginId, key));
	}, [client, identity, key, pluginId]);
	return stored?.identity === identity
		? { set, remove, status: "ready", value: stored.value }
		: { status: "loading" };
};
