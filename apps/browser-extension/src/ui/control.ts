import { Effect, Option, Schema } from "effect";
import { useEffect, useState } from "react";
import { browser } from "wxt/browser";

import type { ExtensionStatus } from "../engine/controls";
import { ControlAnswer, type ControlMessage } from "../messages";
import { canObserve } from "../permissions";

const failedAnswer: ControlAnswer = { failed: true, status: null };

/** Asks the background for something. The answer says whether it happened. */
export const control = (message: ControlMessage) =>
	Effect.tryPromise((): Promise<unknown> => browser.runtime.sendMessage(message)).pipe(
		Effect.map(Schema.decodeUnknownOption(ControlAnswer)),
		Effect.map(Option.getOrElse(() => failedAnswer)),
		Effect.orElseSucceed(() => failedAnswer),
	);

export type OpenTab = { readonly id: number; readonly url: string };

export type ExtensionView = {
	readonly permitted: boolean;
	readonly tab: null | OpenTab;
	readonly status: ExtensionStatus;
};

const loadView = Effect.gen(function* () {
	const [active] = yield* Effect.promise(() =>
		browser.tabs.query({ active: true, currentWindow: true }),
	);
	const tab: null | OpenTab =
		active?.id !== undefined && active.url && /^https?:/.test(active.url)
			? { id: active.id, url: active.url }
			: null;
	const permitted = yield* Effect.promise(canObserve);
	const { status } = yield* control({ tab, type: "status" });
	return status && { tab, status, permitted };
});

/** What the extension is doing, kept current while a page of the extension is open. */
export const useExtensionView = () => {
	const [view, setView] = useState<null | ExtensionView>(null);
	useEffect(() => {
		const reload = () => {
			void Effect.runPromise(
				loadView.pipe(
					Effect.tap((loaded) => Effect.sync(() => setView((current) => loaded ?? current))),
				),
			);
		};
		reload();
		void Effect.runPromise(control({ type: "refresh" }));
		browser.storage.onChanged.addListener(reload);
		browser.permissions.onAdded.addListener(reload);
		browser.permissions.onRemoved.addListener(reload);
		return () => {
			browser.storage.onChanged.removeListener(reload);
			browser.permissions.onAdded.removeListener(reload);
			browser.permissions.onRemoved.removeListener(reload);
		};
	}, []);
	return view;
};
