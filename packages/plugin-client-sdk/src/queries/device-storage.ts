import type { PluginId } from "@ryot-io/contract/schema/brands";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";

import { RyotClientError } from "../client/errors";
import { useRyot } from "./provider";

export type DeviceStorageState<A> =
	| { readonly status: "loading" }
	| {
			readonly value: A | null;
			readonly status: "ready";
			readonly remove: () => void;
			readonly set: (value: A) => void;
			readonly error: null | RyotClientError;
	  };

interface Committed<A> {
	readonly value: A | null;
	readonly identity: string;
}

interface Stored<A> extends Committed<A> {
	readonly error: null | RyotClientError;
}

export const useDeviceStorage = <A>(options: {
	readonly key: string;
	readonly pluginId: PluginId;
	readonly schema: Schema.Codec<A, JsonValue>;
}): DeviceStorageState<A> => {
	const client = useRyot();
	const { key, schema, pluginId } = options;
	const identity = JSON.stringify([pluginId, key]);
	const [stored, setStored] = useState<Stored<A>>();
	const committed = useRef<Committed<A>>(undefined);
	const writes = useRef(0);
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
						if (committed.current?.identity !== identity) {
							committed.current = { value, identity };
						}
						setStored((current) =>
							current?.identity === identity ? current : { value, identity, error: null },
						);
					}),
				),
			),
		);
		return () => {
			Effect.runFork(Fiber.interrupt(fiber));
		};
	}, [client, identity, key, pluginId]);
	const write = useCallback(
		(value: A | null, persist: Effect.Effect<void, RyotClientError>) =>
			Effect.suspend(() => {
				const sequence = ++writes.current;
				setStored({ value, identity, error: null });
				return persist.pipe(
					Effect.matchEffect({
						onSuccess: () =>
							Effect.sync(() => {
								if (committed.current?.identity === identity) {
									committed.current = { value, identity };
								}
							}),
						onFailure: (error) =>
							Effect.sync(() => {
								if (writes.current !== sequence || committed.current?.identity !== identity) {
									return;
								}
								const restored = committed.current.value;
								setStored((current) =>
									current?.identity === identity ? { error, identity, value: restored } : current,
								);
							}),
					}),
				);
			}),
		[identity],
	);
	const set = useCallback(
		(value: A) => {
			Effect.runFork(
				Schema.encodeEffect(schema)(value).pipe(
					Effect.matchEffect({
						onSuccess: (encoded) => write(value, client.deviceStorage.set(pluginId, key, encoded)),
						onFailure: () =>
							Effect.sync(() =>
								setStored((current) =>
									current?.identity === identity
										? { ...current, error: new RyotClientError({ reason: "invalid-input" }) }
										: current,
								),
							),
					}),
				),
			);
		},
		[client, identity, key, pluginId, schema, write],
	);
	const remove = useCallback(() => {
		Effect.runFork(write(null, client.deviceStorage.remove(pluginId, key)));
	}, [client, key, pluginId, write]);
	return stored?.identity === identity
		? { set, remove, status: "ready", value: stored.value, error: stored.error }
		: { status: "loading" };
};
