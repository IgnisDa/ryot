import { afterEach, describe, expect } from "bun:test";

import type { ManagedAssetLocator } from "@ryot-app/contract/modules/assets/schemas";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { compareCodeUnits } from "@ryot-app/ts-utils/order";
import { waitFor } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

import type { RyotClientAdapter } from "../client/adapter";
import { RyotClientError } from "../client/errors";
import { RyotProvider } from "../queries/provider";
import { createTestRyotClock } from "../testing";
import { managedAssetBatches } from "./keys";
import { ManagedAssetProvider, useAssetUrl, useManagedAssetUrl } from "./provider";

type TestClock = ReturnType<typeof createTestRyotClock>;

const roots: Root[] = [];
const clocks: TestClock[] = [];

const makeLocators = (count: number): readonly ManagedAssetLocator[] =>
	Array.from({ length: count }, (_, index) => ({ type: "s3", key: `asset-${index}` }));

const render = (adapter: Partial<RyotClientAdapter>, children: ReactNode) => {
	const clock = createTestRyotClock(adapter);
	clocks.push(clock);
	const container = document.createElement("div");
	document.body.append(container);
	const root = createRoot(container);
	roots.push(root);
	act(() => root.render(<RyotProvider runtime={clock.runtime}>{children}</RyotProvider>));
	return {
		clock,
		container,
		rerender: (next: ReactNode) =>
			act(() => root.render(<RyotProvider runtime={clock.runtime}>{next}</RyotProvider>)),
	};
};

const successfulAdapter = (
	calls: (readonly ManagedAssetLocator[])[],
	expiresAt = "2026-09-04T13:00:00.000Z",
): Partial<RyotClientAdapter> => ({
	resolveAssets: (assets) => {
		calls.push(assets);
		return Effect.succeed(
			assets.map((asset) => ({
				asset,
				expiresAt,
				url: `https://cdn.test/${asset.type}-${asset.key}`,
			})),
		);
	},
});

afterEach(() => {
	for (const root of roots.splice(0)) {
		act(() => root.unmount());
	}
	return Effect.runPromise(
		Effect.andThen(
			Effect.forEach(clocks.splice(0), (clock) => Effect.promise(() => clock.dispose()), {
				discard: true,
				concurrency: "unbounded",
			}),
			Effect.sync(() => {
				document.body.innerHTML = "";
			}),
		),
	);
});

describe("managedAssetBatches", () => {
	it("deduplicates, sorts, and chunks locators into batches of at most 64", () => {
		const batches = managedAssetBatches([...makeLocators(65), { type: "s3", key: "asset-0" }]);

		expect(batches.map((batch) => batch.locators.length)).toEqual([64, 1]);
		expect(batches.flatMap((batch) => batch.locators)).toEqual(
			[...makeLocators(65)].sort((left, right) =>
				compareCodeUnits(`${left.type}:${left.key}`, `${right.type}:${right.key}`),
			),
		);
	});

	it("canonicalizes duplicate and reordered locators to the same batch key", () => {
		const first = managedAssetBatches([
			{ key: "b", type: "s3" },
			{ key: "a", type: "local" },
			{ key: "b", type: "s3" },
		]);
		const second = managedAssetBatches([
			{ key: "a", type: "local" },
			{ key: "b", type: "s3" },
		]);

		expect(first.map((batch) => batch.key)).toEqual(second.map((batch) => batch.key));
	});

	it("produces no batches for an empty locator list", () => {
		expect(managedAssetBatches([])).toEqual([]);
	});
});

describe("ManagedAssetProvider", () => {
	it.live(
		"issues one resolve query per batch and none for an empty provider",
		() =>
			Effect.gen(function* () {
				const calls: (readonly ManagedAssetLocator[])[] = [];
				render(
					successfulAdapter(calls),
					<>
						<ManagedAssetProvider assets={makeLocators(65)}>content</ManagedAssetProvider>
						<ManagedAssetProvider assets={[]}>empty</ManagedAssetProvider>
					</>,
				);

				yield* Effect.promise(() =>
					waitFor(() => expect(calls.map((batch) => batch.length)).toEqual([64, 1])),
				);
			}),
		testTimeout,
	);

	it.live(
		"does not query again for an equivalent reordered locator list",
		() =>
			Effect.gen(function* () {
				const calls: (readonly ManagedAssetLocator[])[] = [];
				const locators = makeLocators(3);
				const mounted = render(
					successfulAdapter(calls),
					<ManagedAssetProvider assets={locators}>content</ManagedAssetProvider>,
				);
				yield* Effect.promise(() => waitFor(() => expect(calls).toHaveLength(1)));

				mounted.rerender(
					<ManagedAssetProvider assets={[...locators].toReversed()}>content</ManagedAssetProvider>,
				);
				yield* Effect.promise(() => mounted.clock.advance(0));

				expect(calls).toHaveLength(1);
			}),
		testTimeout,
	);

	it.live(
		"refreshes one minute before the earliest expiry",
		() =>
			Effect.gen(function* () {
				const calls: (readonly ManagedAssetLocator[])[] = [];
				const clock = createTestRyotClock(successfulAdapter(calls, "2026-09-04T12:05:00.000Z"));
				clocks.push(clock);
				yield* Effect.promise(() => clock.setTime(Date.parse("2026-09-04T12:00:00.000Z")));
				const container = document.createElement("div");
				document.body.append(container);
				const root = createRoot(container);
				roots.push(root);
				act(() =>
					root.render(
						<RyotProvider runtime={clock.runtime}>
							<ManagedAssetProvider assets={makeLocators(1)}>content</ManagedAssetProvider>
						</RyotProvider>,
					),
				);
				yield* Effect.promise(() => waitFor(() => expect(calls).toHaveLength(1)));

				yield* Effect.promise(() => clock.advance(4 * 60_000 - 1));
				expect(calls).toHaveLength(1);
				yield* Effect.promise(() => clock.advance(1));
				yield* Effect.promise(() => waitFor(() => expect(calls).toHaveLength(2)));
			}),
		testTimeout,
	);

	it.live(
		"retains the cached URL when an expiry refresh fails",
		() =>
			Effect.gen(function* () {
				const asset = { type: "s3", key: "cover" } as const;
				let calls = 0;
				const clock = createTestRyotClock({
					resolveAssets: (assets) => {
						calls++;
						if (calls > 1) {
							return Effect.fail(new RyotClientError({ reason: "transport" }));
						}
						return Effect.succeed(
							assets.map((requested) => ({
								asset: requested,
								url: "https://cdn.test/stable-cover",
								expiresAt: "2026-09-04T12:05:00.000Z",
							})),
						);
					},
				});
				clocks.push(clock);
				yield* Effect.promise(() => clock.setTime(Date.parse("2026-09-04T12:00:00.000Z")));
				const Probe = () => <p>{useManagedAssetUrl(asset) ?? "placeholder"}</p>;
				const container = document.createElement("div");
				document.body.append(container);
				const root = createRoot(container);
				roots.push(root);
				act(() =>
					root.render(
						<RyotProvider runtime={clock.runtime}>
							<ManagedAssetProvider assets={[asset]}>
								<Probe />
							</ManagedAssetProvider>
						</RyotProvider>,
					),
				);
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toBe("https://cdn.test/stable-cover")),
				);

				yield* Effect.promise(() => clock.advance(4 * 60_000));
				yield* Effect.promise(() => waitFor(() => expect(calls).toBe(2)));
				expect(container.textContent).toBe("https://cdn.test/stable-cover");
			}),
		testTimeout,
	);

	it.live(
		"returns remote asset URLs directly and resolves managed assets through the provider",
		() =>
			Effect.gen(function* () {
				const managed = { type: "s3", key: "cover" } as const;
				const Probe = () => (
					<p>
						{useAssetUrl({ type: "remote", url: "https://img.test/a.png" })}|
						{useAssetUrl(managed) ?? "placeholder"}
					</p>
				);
				const { container } = render(
					successfulAdapter([]),
					<ManagedAssetProvider assets={[managed]}>
						<Probe />
					</ManagedAssetProvider>,
				);
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(container.textContent).toBe("https://img.test/a.png|https://cdn.test/s3-cover"),
					),
				);
			}),
		testTimeout,
	);
});
