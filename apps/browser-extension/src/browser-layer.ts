import { Effect, Layer, Option, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { browser } from "wxt/browser";

import { Connections } from "./engine/connection";
import { Controls } from "./engine/controls";
import { Observers, PageReader } from "./engine/observers";
import { Outbox } from "./engine/outbox";
import { PageFacts } from "./engine/page";
import { RyotServer } from "./engine/server";
import { type StorageArea, Store } from "./engine/store";
import { catalogLocalesFor, extensionLocale } from "./locale";
import { READ_PAGE } from "./messages";

const area = (name: "local" | "session"): StorageArea => ({
	clear: () => browser.storage[name].clear(),
	get: (key) => browser.storage[name].get(key),
	set: (key, value) => browser.storage[name].set({ [key]: value }),
});

const PageReaderLive = Layer.succeed(PageReader, {
	read: (tabId) =>
		Effect.tryPromise((): Promise<unknown> =>
			browser.tabs.sendMessage(tabId, READ_PAGE, { frameId: 0 }),
		).pipe(
			Effect.timeout("2 seconds"),
			Effect.map(Schema.decodeUnknownOption(PageFacts)),
			Effect.map(Option.getOrNull),
			Effect.orElseSucceed(() => null),
		),
});

export const ExtensionLive = Observers.layer.pipe(
	Layer.provideMerge(Controls.layer),
	Layer.provideMerge(Outbox.layer),
	Layer.provideMerge(
		RyotServer.layer(import.meta.env.RYOT_VERSION, () => catalogLocalesFor(extensionLocale())),
	),
	Layer.provideMerge(Connections.layer),
	Layer.provideMerge(
		Layer.mergeAll(
			PageReaderLive,
			FetchHttpClient.layer,
			Store.layer({ local: area("local"), session: area("session") }),
		),
	),
);
