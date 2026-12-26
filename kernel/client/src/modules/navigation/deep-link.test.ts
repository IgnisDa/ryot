import { describe, expect } from "bun:test";

import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import {
	createDeepLinkBridge,
	type DeepLinkNavigator,
	makeDeepLinkClaims,
	type NativeAppSource,
	resolveDeepLinkHref,
	takeLaunchUrl,
} from "#/modules/navigation/deep-link";

const RETURN_PATH = "/settings/oauth-return";

const RETURN_URL = "io.ryot.app:/settings/oauth-return#connection=connection-1&secret=secret-1";

type Recorded = { readonly href: string; readonly replace: boolean };

const makeHarness = (launchUrl: null | string = null) => {
	let exited = 0;
	let backCount = 0;
	let dismissed = 0;
	let canGoBack = false;
	let overlayOpen = false;
	const removed: Array<string> = [];
	const navigated: Array<Recorded> = [];
	let backButton: undefined | (() => void);
	let urlOpen: undefined | ((url: string) => void);

	const source: NativeAppSource = {
		exitApp: () => {
			exited += 1;
		},
		getLaunchUrl: () => Effect.succeed(launchUrl),
		onUrlOpen: (handler) => {
			urlOpen = handler;
			return Effect.succeed(() => removed.push("appUrlOpen"));
		},
		onBackButton: (handler) => {
			backButton = handler;
			return Effect.succeed(() => removed.push("backButton"));
		},
	};

	const navigator: DeepLinkNavigator = {
		canGoBack: () => canGoBack,
		back: () => {
			backCount += 1;
		},
		navigate: (href, options) => {
			navigated.push({ href, replace: options.replace });
		},
		dismissOverlay: () => {
			if (!overlayOpen) {
				return false;
			}
			overlayOpen = false;
			dismissed += 1;
			return true;
		},
	};

	return {
		source,
		removed,
		navigator,
		navigated,
		claims: makeDeepLinkClaims(),
		pressBack: () => backButton?.(),
		openUrl: (url: string) => urlOpen?.(url),
		allowBack: () => {
			canGoBack = true;
		},
		openOverlay: () => {
			overlayOpen = true;
		},
		counts: () => ({ exited, backCount, dismissed }),
	};
};

describe("resolveDeepLinkHref", () => {
	it("preserves authority-free OAuth callback queries", () => {
		expect(resolveDeepLinkHref("io.ryot.app:/auth/callback?code=code-1&state=state-1")).toBe(
			"/auth/callback?code=code-1&state=state-1",
		);
		expect(
			resolveDeepLinkHref("io.ryot.app.dev:/auth/callback?error=access_denied&state=state-2"),
		).toBe("/auth/callback?error=access_denied&state=state-2");
	});

	it("uses the path of an http or https link", () => {
		expect(resolveDeepLinkHref("https://ryot.io/other/records/123")).toBe("/other/records/123");
	});
});

describe("takeLaunchUrl", () => {
	it.live(
		"opens the launch URL once however often the page reloads",
		() =>
			Effect.gen(function* () {
				const stored = new Map<string, string>();
				const storage = {
					getItem: (key: string) => stored.get(key) ?? null,
					setItem: (key: string, value: string) => void stored.set(key, value),
				};
				const launchUrl = Effect.succeed("io.ryot.app:/auth/callback?code=code-1&state=state-1");

				expect(yield* takeLaunchUrl(storage, launchUrl)).toBe(
					"io.ryot.app:/auth/callback?code=code-1&state=state-1",
				);
				expect(yield* takeLaunchUrl(storage, launchUrl)).toBeNull();
			}),
		testTimeout,
	);
});

describe("createDeepLinkBridge", () => {
	it.live(
		"replaces the current entry for a launch URL and pushes for a later one",
		() =>
			Effect.gen(function* () {
				const harness = makeHarness("io.ryot.app://e/entity123");
				const bridge = createDeepLinkBridge(harness.source, harness.navigator, harness.claims);
				yield* Effect.promise(() => Promise.resolve());

				harness.openUrl("io.ryot.app.dev://fixture/search");
				bridge.destroy();

				expect(harness.navigated).toEqual([
					{ replace: true, href: "/e/entity123" },
					{ replace: false, href: "/fixture/search" },
				]);
			}),
		testTimeout,
	);

	it.live(
		"ignores a link that does not resolve to an application route",
		() =>
			Effect.gen(function* () {
				const harness = makeHarness();
				const bridge = createDeepLinkBridge(harness.source, harness.navigator, harness.claims);
				yield* Effect.promise(() => Promise.resolve());

				harness.openUrl("other://fixture");
				bridge.destroy();

				expect(harness.navigated).toEqual([]);
			}),
		testTimeout,
	);

	it.live(
		"dismisses an open overlay before it pops history",
		() =>
			Effect.gen(function* () {
				const harness = makeHarness();
				const bridge = createDeepLinkBridge(harness.source, harness.navigator, harness.claims);
				yield* Effect.promise(() => Promise.resolve());

				harness.allowBack();
				harness.openOverlay();
				harness.pressBack();
				expect(harness.counts()).toEqual({ exited: 0, backCount: 0, dismissed: 1 });

				harness.pressBack();
				expect(harness.counts()).toEqual({ exited: 0, backCount: 1, dismissed: 1 });

				bridge.destroy();
			}),
		testTimeout,
	);

	it.live(
		"removes every listener once and ignores events after disposal",
		() =>
			Effect.gen(function* () {
				const harness = makeHarness();
				const bridge = createDeepLinkBridge(harness.source, harness.navigator, harness.claims);
				yield* Effect.promise(() => Promise.resolve());

				bridge.destroy();
				bridge.destroy();
				harness.openUrl("io.ryot.app://fixture");
				harness.pressBack();

				expect(harness.removed).toEqual(["appUrlOpen", "backButton"]);
				expect(harness.navigated).toEqual([]);
				expect(harness.counts()).toEqual({ exited: 0, backCount: 0, dismissed: 0 });
			}),
		testTimeout,
	);

	it.live(
		"hands a claimed return URL to its claim instead of navigating",
		() =>
			Effect.gen(function* () {
				const harness = makeHarness();
				const claimed: string[] = [];
				harness.claims.claim(RETURN_PATH, (url) => claimed.push(url));
				const bridge = createDeepLinkBridge(harness.source, harness.navigator, harness.claims);
				yield* Effect.promise(() => Promise.resolve());

				harness.openUrl(RETURN_URL);
				harness.openUrl("io.ryot.app://fixture");
				bridge.destroy();

				expect(claimed).toEqual([RETURN_URL]);
				expect(harness.navigated).toEqual([{ replace: false, href: "/fixture" }]);
			}),
		testTimeout,
	);

	it.live(
		"routes a return URL through the router once its claim is released",
		() =>
			Effect.gen(function* () {
				const harness = makeHarness();
				const claimed: string[] = [];
				const release = harness.claims.claim(RETURN_PATH, (url) => claimed.push(url));
				const bridge = createDeepLinkBridge(harness.source, harness.navigator, harness.claims);
				yield* Effect.promise(() => Promise.resolve());

				release();
				harness.openUrl(RETURN_URL);
				bridge.destroy();

				expect(claimed).toEqual([]);
				expect(harness.navigated).toEqual([{ replace: false, href: RETURN_PATH }]);
			}),
		testTimeout,
	);

	it.live(
		"hands a claimed launch URL to its claim instead of navigating",
		() =>
			Effect.gen(function* () {
				const harness = makeHarness(RETURN_URL);
				const claimed: string[] = [];
				harness.claims.claim(RETURN_PATH, (url) => claimed.push(url));
				const bridge = createDeepLinkBridge(harness.source, harness.navigator, harness.claims);
				yield* Effect.promise(() => Promise.resolve());
				bridge.destroy();

				expect(claimed).toEqual([RETURN_URL]);
				expect(harness.navigated).toEqual([]);
			}),
		testTimeout,
	);
});
