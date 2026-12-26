import { describe, expect } from "bun:test";

import { Capacitor } from "@capacitor/core";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Layer } from "effect";

import type { ServerOrigin } from "#/api/origin";
import { LocalNetwork } from "#/modules/server/local-network";
import { ServerService } from "#/modules/server/service";
import { makeAuthStub, mountRoute, unauthenticated } from "#/routes/-route-fixtures";

const localServer = "https://192.168.1.20";

const makeView = (answer: { granted: boolean }) => {
	const calls: string[] = [];
	const selection: { current: null | ServerOrigin } = { current: null };
	mountRoute("/onboarding", {
		overrides: Layer.mergeAll(
			makeAuthStub({}, unauthenticated),
			Layer.succeed(LocalNetwork, {
				needsPermission: (origin) => Effect.succeed(origin === localServer && !answer.granted),
				request: Effect.sync(() => {
					calls.push("request");
					return answer.granted;
				}),
			}),
			Layer.succeed(ServerService, {
				forgetCompatibility: Effect.void,
				selected: Effect.sync(() => selection.current),
				compatibility: () => Effect.succeed({ code: "compatible" }),
				connect: (origin) =>
					Effect.sync(() => {
						calls.push(`connect ${origin}`);
						selection.current = origin;
					}),
			}),
		),
	});
	return calls;
};

const asNative = <A, E>(effect: Effect.Effect<A, E>) => {
	const native = Capacitor.isNativePlatform;
	Capacitor.isNativePlatform = () => true;
	return effect.pipe(Effect.ensuring(Effect.sync(() => (Capacitor.isNativePlatform = native))));
};

const enterLocalServer = Effect.fn(function* (user: ReturnType<typeof userEvent.setup>) {
	yield* Effect.promise(() => screen.findByRole("radio", { name: /Self-hosted/ }));
	yield* Effect.promise(() => user.click(screen.getByRole("radio", { name: /Self-hosted/ })));
	yield* Effect.promise(() => user.type(screen.getByLabelText("Server URL"), localServer));
	yield* Effect.promise(() => user.click(screen.getByRole("button", { name: "Continue" })));
	yield* Effect.promise(() => screen.findByRole("button", { name: "Allow access" }));
});

describe("onboarding route", () => {
	it.live(
		"explains local network access before Android asks for it, then connects",
		() =>
			asNative(
				Effect.gen(function* () {
					const user = userEvent.setup();
					const answer = { granted: false };
					const calls = makeView(answer);

					yield* enterLocalServer(user);
					expect(screen.getByText(/This server is on your local network/)).toBeTruthy();
					expect(calls).toEqual([]);

					answer.granted = true;
					yield* Effect.promise(() =>
						user.click(screen.getByRole("button", { name: "Allow access" })),
					);
					expect(calls).toEqual(["request", `connect ${localServer}`]);
				}),
			),
		testTimeout,
	);

	it.live(
		"points to Android settings instead of connecting when access is refused",
		() =>
			asNative(
				Effect.gen(function* () {
					const user = userEvent.setup();
					const calls = makeView({ granted: false });

					yield* enterLocalServer(user);
					yield* Effect.promise(() =>
						user.click(screen.getByRole("button", { name: "Allow access" })),
					);
					yield* Effect.promise(() => screen.findByText(/Allow it for Ryot in Android settings/));
					expect(calls).toEqual(["request"]);
				}),
			),
		testTimeout,
	);
});
