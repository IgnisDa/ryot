import { describe, expect } from "bun:test";

import type {
	CreateOAuthConnectionBody,
	OAuthConnectionStatus,
} from "@ryot-io/contract/modules/oauth-connections/schemas";
import { OAuthConnectionId } from "@ryot-io/contract/schema/brands";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { bindTestRequest } from "@ryot-io/ryotql-recipes/test-utils";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Context, Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";

import { ServerOrigin } from "#/api/origin";
import { makeAuthenticatedApiStub, makeRyotQLApi } from "#/api/ports.test-layer";
import { makeRuntimeOAuthClient, RuntimeOAuthClientService } from "#/modules/auth/runtime-client";
import {
	OAuthConnectPlatform,
	OAuthConnectService,
	type OAuthPopup,
} from "#/modules/integrations/oauth-connect";
import { DeepLinkClaims, makeDeepLinkClaims } from "#/modules/navigation/deep-link";

const RETURN_PATH = "/settings/oauth-return";
const AUTHORIZE_URL = "https://accounts.example/authorize?state=state-1";
const connectionId = OAuthConnectionId.make("connection-1");
const scope = { userId: "user-1", serverUrl: ServerOrigin.make("https://ryot.example") };

type StatusReply = "not-found" | OAuthConnectionStatus;

type TestPopup = OAuthPopup & { closed: boolean; closeCount: number };

const makeHarness = (
	options: {
		readonly native?: boolean;
		readonly blockPopup?: boolean;
		readonly authorizeUrl?: string;
	} = {},
) => {
	const claims = makeDeepLinkClaims();
	const popups: TestPopup[] = [];
	const wakes = new Set<() => void>();
	const finished = new Set<() => void>();
	const browserOpened: string[] = [];
	const creates: CreateOAuthConnectionBody[] = [];
	const completes: { readonly secret: string; readonly connectionId: string }[] = [];
	const state = { reads: 0, browserClosed: 0, status: "pending" as StatusReply };

	const platform = Layer.succeed(OAuthConnectPlatform, {
		onWake: (handler) => {
			wakes.add(handler);
			return () => void wakes.delete(handler);
		},
		browser: {
			close: Effect.sync(() => {
				state.browserClosed += 1;
			}),
			open: (url) => Effect.sync(() => void browserOpened.push(url)),
			onFinished: (handler) =>
				Effect.sync(() => {
					finished.add(handler);
					return () => void finished.delete(handler);
				}),
		},
		openPopup: () => {
			if (options.blockPopup === true) {
				return null;
			}
			const popup: TestPopup = {
				closed: false,
				closeCount: 0,
				opener: "opener",
				location: { href: "about:blank" },
				close: () => {
					popup.closed = true;
					popup.closeCount += 1;
				},
			};
			popups.push(popup);
			return popup;
		},
	});

	const api = makeAuthenticatedApiStub({
		oauthConnections: {
			create: (_scope, request) =>
				Effect.sync(() => {
					creates.push(request.payload);
					return { connectionId, authorizeUrl: options.authorizeUrl ?? AUTHORIZE_URL };
				}),
			complete: (_scope, request) =>
				Effect.sync(() => {
					completes.push({
						secret: request.payload.secret,
						connectionId: request.params.connectionId,
					});
					return { id: request.params.connectionId };
				}),
		},
	});
	const queries = makeRyotQLApi({
		execute: (_scope, request) =>
			Effect.suspend(() => {
				if (!("connection" in bindTestRequest(request.payload).queries)) {
					return Effect.die("Unexpected RyotQL document");
				}
				state.reads += 1;
				return Effect.succeed({
					data: {
						connection: {
							type: "rows" as const,
							pageInfo: { limit: 1, hasMore: false, nextCursor: null },
							items: state.status === "not-found" ? [] : [{ status: state.status }],
						},
					},
				});
			}),
	});

	const runtimeClient = Layer.effect(
		RuntimeOAuthClientService,
		makeRuntimeOAuthClient({
			isNative: () => options.native === true,
			getApplicationId: Effect.succeed("io.ryot.app"),
		}),
	);

	const service = Layer.build(
		OAuthConnectService.layer.pipe(
			Layer.provide(
				Layer.mergeAll(
					platform,
					api,
					queries,
					runtimeClient,
					Layer.succeed(DeepLinkClaims, claims),
				),
			),
		),
	).pipe(
		Effect.map((context) => Context.get(context, OAuthConnectService)),
		Effect.scoped,
	);

	const controller = new AbortController();
	const input = {
		scope,
		field: "account",
		signal: controller.signal,
		integrationProvider: { slug: "example-service", owner: { kind: "kernel" as const } },
	};

	return {
		state,
		wakes,
		input,
		claims,
		popups,
		service,
		creates,
		finished,
		completes,
		controller,
		browserOpened,
		returnUrl: (url: string) => claims.dispatch(RETURN_PATH, url),
		wake: () => {
			for (const handler of wakes) {
				handler();
			}
		},
		isClaimed: () => claims.dispatch(RETURN_PATH, "io.ryot.app:/settings/oauth-return"),
		finishBrowser: () => {
			for (const handler of finished) {
				handler();
			}
		},
		reportPopupsClosed: () => {
			for (const popup of popups) {
				popup.closed = true;
			}
		},
	};
};

const settle = Effect.gen(function* () {
	for (let index = 0; index < 5; index++) {
		yield* Effect.yieldNow;
	}
});

describe("OAuth connect on the web", () => {
	it.effect(
		"opens the popup and severs its opener before any asynchronous step",
		() =>
			Effect.gen(function* () {
				const harness = makeHarness();
				const service = yield* harness.service;

				const attempt = service.connect(harness.input);

				expect(harness.popups).toHaveLength(1);
				expect(harness.popups.at(0)?.opener).toBeNull();
				expect(harness.popups.at(0)?.location.href).toBe("about:blank");
				expect(harness.creates).toEqual([]);

				harness.controller.abort();
				expect(yield* attempt).toEqual({ kind: "cancelled" });
			}),
		testTimeout,
	);

	it.effect(
		"reports a blocked popup without creating a connection",
		() =>
			Effect.gen(function* () {
				const harness = makeHarness({ blockPopup: true });
				const service = yield* harness.service;

				expect(yield* service.connect(harness.input)).toEqual({
					kind: "failed",
					message: kernelMessage("client.integrations.oauth.popup-blocked"),
				});
				expect(harness.creates).toEqual([]);
			}),
		testTimeout,
	);

	it.effect(
		"rejects a non-https authorization URL and closes the popup",
		() =>
			Effect.gen(function* () {
				const harness = makeHarness({ authorizeUrl: "javascript:alert(1)" });
				const service = yield* harness.service;

				expect(yield* service.connect(harness.input)).toEqual({
					kind: "failed",
					message: kernelMessage("ui.oauth-field.connect-failed"),
				});
				expect(harness.popups.at(0)?.location.href).toBe("about:blank");
				expect(harness.popups.at(0)?.closed).toBe(true);
				expect(harness.state.reads).toBe(0);
			}),
		testTimeout,
	);

	it.effect(
		"navigates the popup and polls until the connection is connected",
		() =>
			Effect.gen(function* () {
				const harness = makeHarness();
				const service = yield* harness.service;

				const fiber = yield* Effect.forkChild(service.connect(harness.input));
				yield* settle;
				expect(harness.creates).toEqual([
					{
						field: "account",
						client: { kind: "web" },
						integrationProvider: { slug: "example-service", owner: { kind: "kernel" } },
					},
				]);
				expect(harness.popups.at(0)?.location.href).toBe(AUTHORIZE_URL);
				expect(harness.state.reads).toBe(1);

				yield* TestClock.adjust("1 second");
				expect(harness.state.reads).toBe(2);
				harness.state.status = "authorized";
				yield* TestClock.adjust("2 seconds");
				expect(harness.state.reads).toBe(3);
				harness.state.status = "connected";
				yield* TestClock.adjust("4 seconds");

				expect(yield* Fiber.join(fiber)).toEqual({ connectionId, kind: "connected" });
				expect(harness.popups.at(0)?.closed).toBe(false);
				expect(harness.wakes.size).toBe(0);
			}),
		testTimeout,
	);

	it.effect.each([
		["failed", kernelMessage("client.integrations.oauth.not-authorized")],
		["expired", kernelMessage("client.integrations.oauth.expired")],
		["not-found", kernelMessage("client.integrations.oauth.missing")],
	] as const)(
		"ends a %s connection as failed and closes the popup",
		([status, message]) =>
			Effect.gen(function* () {
				const harness = makeHarness();
				const service = yield* harness.service;

				const fiber = yield* Effect.forkChild(service.connect(harness.input));
				yield* settle;
				harness.state.status = status;
				yield* TestClock.adjust("1 second");

				expect(yield* Fiber.join(fiber)).toEqual({ message, kind: "failed" });
				expect(harness.popups.at(0)?.closed).toBe(true);
			}),
		testTimeout,
	);

	it.effect(
		"reads the status immediately when the window wakes",
		() =>
			Effect.gen(function* () {
				const harness = makeHarness();
				const service = yield* harness.service;

				const fiber = yield* Effect.forkChild(service.connect(harness.input));
				yield* settle;
				harness.state.status = "connected";
				harness.wake();
				yield* settle;

				expect(yield* Fiber.join(fiber)).toEqual({ connectionId, kind: "connected" });
				expect(harness.state.reads).toBe(2);
			}),
		testTimeout,
	);

	it.effect(
		"keeps polling while the popup reports itself closed",
		() =>
			Effect.gen(function* () {
				const harness = makeHarness();
				const service = yield* harness.service;

				const fiber = yield* Effect.forkChild(service.connect(harness.input));
				yield* settle;
				harness.reportPopupsClosed();
				yield* TestClock.adjust("1 minute");
				expect(fiber.pollUnsafe()).toBeUndefined();

				harness.state.status = "connected";
				yield* TestClock.adjust("5 seconds");

				expect(yield* Fiber.join(fiber)).toEqual({ connectionId, kind: "connected" });
				expect(harness.popups.at(0)?.closeCount).toBe(0);
			}),
		testTimeout,
	);

	it.effect(
		"cancels on abort, closes the popup, and stops polling",
		() =>
			Effect.gen(function* () {
				const harness = makeHarness();
				const service = yield* harness.service;

				const fiber = yield* Effect.forkChild(service.connect(harness.input));
				yield* settle;
				harness.controller.abort();

				expect(yield* Fiber.join(fiber)).toEqual({ kind: "cancelled" });
				expect(harness.popups.at(0)?.closed).toBe(true);
				expect(harness.wakes.size).toBe(0);
				const reads = harness.state.reads;
				yield* TestClock.adjust("1 minute");
				expect(harness.state.reads).toBe(reads);
			}),
		testTimeout,
	);

	it.effect(
		"fails after ten minutes and closes the popup",
		() =>
			Effect.gen(function* () {
				const harness = makeHarness();
				const service = yield* harness.service;

				const fiber = yield* Effect.forkChild(service.connect(harness.input));
				yield* settle;
				yield* TestClock.adjust("10 minutes");

				expect(yield* Fiber.join(fiber)).toEqual({
					kind: "failed",
					message: kernelMessage("client.integrations.oauth.expired"),
				});
				expect(harness.popups.at(0)?.closed).toBe(true);
			}),
		testTimeout,
	);
});

describe("OAuth connect in the native app", () => {
	const secretUrl = "io.ryot.app:/settings/oauth-return#connection=connection-1&secret=secret-1";

	it.effect(
		"completes a matching return, closes the browser, and releases the claim",
		() =>
			Effect.gen(function* () {
				const harness = makeHarness({ native: true });
				const service = yield* harness.service;

				const fiber = yield* Effect.forkChild(service.connect(harness.input));
				yield* settle;
				expect(harness.popups).toEqual([]);
				expect(harness.browserOpened).toEqual([AUTHORIZE_URL]);
				expect(harness.creates).toEqual([
					{
						field: "account",
						client: { kind: "native", applicationId: "io.ryot.app" },
						integrationProvider: { slug: "example-service", owner: { kind: "kernel" } },
					},
				]);

				harness.returnUrl(secretUrl);

				expect(yield* Fiber.join(fiber)).toEqual({ connectionId, kind: "connected" });
				expect(harness.completes).toEqual([{ connectionId, secret: "secret-1" }]);
				expect(harness.state.browserClosed).toBe(1);
				expect(harness.isClaimed()).toBe(false);
				expect(harness.finished.size).toBe(0);
			}),
		testTimeout,
	);

	it.effect(
		"ignores return URLs that do not match the attempt and keeps waiting",
		() =>
			Effect.gen(function* () {
				const harness = makeHarness({ native: true });
				const service = yield* harness.service;

				const fiber = yield* Effect.forkChild(service.connect(harness.input));
				yield* settle;
				harness.returnUrl(
					"io.ryot.app.dev:/settings/oauth-return#connection=connection-1&secret=secret-1",
				);
				harness.returnUrl("io.ryot.app:/settings/oauth-return#connection=connection-2&secret=x");
				harness.returnUrl("io.ryot.app:/settings/oauth-return#status=failed");
				harness.returnUrl("io.ryot.app:/settings/oauth-return");
				yield* settle;
				expect(fiber.pollUnsafe()).toBeUndefined();
				expect(harness.isClaimed()).toBe(true);

				harness.returnUrl(
					"io.ryot.app:/settings/oauth-return#connection=connection-1&status=failed",
				);

				expect(yield* Fiber.join(fiber)).toEqual({
					kind: "failed",
					message: kernelMessage("client.integrations.oauth.not-authorized"),
				});
				expect(harness.completes).toEqual([]);
				expect(harness.isClaimed()).toBe(false);
				expect(harness.finished.size).toBe(0);
			}),
		testTimeout,
	);

	it.effect(
		"still completes a return that arrives within the grace period",
		() =>
			Effect.gen(function* () {
				const harness = makeHarness({ native: true });
				const service = yield* harness.service;

				const fiber = yield* Effect.forkChild(service.connect(harness.input));
				yield* settle;
				harness.finishBrowser();
				yield* TestClock.adjust("4 seconds");
				harness.returnUrl(secretUrl);

				expect(yield* Fiber.join(fiber)).toEqual({ connectionId, kind: "connected" });
				expect(harness.completes).toEqual([{ connectionId, secret: "secret-1" }]);
			}),
		testTimeout,
	);

	it.effect(
		"cancels once the browser closes and the grace period elapses",
		() =>
			Effect.gen(function* () {
				const harness = makeHarness({ native: true });
				const service = yield* harness.service;

				const fiber = yield* Effect.forkChild(service.connect(harness.input));
				yield* settle;
				harness.finishBrowser();
				yield* TestClock.adjust("5 seconds");

				expect(yield* Fiber.join(fiber)).toEqual({ kind: "cancelled" });
				expect(harness.completes).toEqual([]);
				expect(harness.isClaimed()).toBe(false);
				expect(harness.finished.size).toBe(0);
			}),
		testTimeout,
	);

	it.effect(
		"releases the claim and listener when the attempt is aborted",
		() =>
			Effect.gen(function* () {
				const harness = makeHarness({ native: true });
				const service = yield* harness.service;

				const fiber = yield* Effect.forkChild(service.connect(harness.input));
				yield* settle;
				expect(harness.isClaimed()).toBe(true);
				harness.controller.abort();

				expect(yield* Fiber.join(fiber)).toEqual({ kind: "cancelled" });
				expect(harness.isClaimed()).toBe(false);
				expect(harness.finished.size).toBe(0);
			}),
		testTimeout,
	);
});
