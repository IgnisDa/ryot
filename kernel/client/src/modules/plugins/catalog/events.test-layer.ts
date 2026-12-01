import { Effect, Layer } from "effect";

import {
	PluginCatalogEventsService,
	type PluginCatalogListeners,
} from "#/modules/plugins/catalog/events";

export const makePluginCatalogEventsTestLayer = () => {
	let subscriptionCount = 0;
	const subscribers = new Set<PluginCatalogListeners>();

	return {
		isSubscribed: () => subscribers.size > 0,
		getSubscriptionCount: () => subscriptionCount,
		send: () => {
			for (const listeners of subscribers) {
				listeners.onInvalidated();
			}
		},
		connect: (version: string) => {
			for (const listeners of subscribers) {
				listeners.onConnected(version);
			}
		},
		layer: Layer.succeed(PluginCatalogEventsService, {
			subscribe: (_scope, listeners) =>
				Effect.acquireRelease(
					Effect.sync(() => {
						subscriptionCount += 1;
						subscribers.add(listeners);
					}),
					() => Effect.sync(() => subscribers.delete(listeners)),
				).pipe(Effect.andThen(Effect.never), Effect.scoped),
		}),
	};
};
