import { describe, expect } from "bun:test";

import { testTimeout } from "@ryot-app/testing/test-timeout";
import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	Outlet,
	RouterProvider,
} from "@tanstack/react-router";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Layer, ManagedRuntime } from "effect";

import type { UmamiSettings } from "#/modules/analytics/payload";
import { AnalyticsProvider, useTrackEvent } from "#/modules/analytics/provider";
import { AnalyticsService } from "#/modules/analytics/service";

type Sent = Parameters<AnalyticsService["Service"]["send"]>[0];

const settings = { websiteId: "website-id", hostUrl: "https://umami.example.com" };

function TrackButton() {
	const trackEvent = useTrackEvent();
	return (
		<button type="button" onClick={() => trackEvent("Create Backup")}>
			Track
		</button>
	);
}

const mount = (umami: undefined | UmamiSettings) => {
	const sent: Sent[] = [];
	const runtime = ManagedRuntime.make(
		Layer.succeed(AnalyticsService, {
			send: (options) => Effect.sync(() => void sent.push(options)),
		}),
	);
	const root = createRootRoute({
		component: () => (
			<AnalyticsProvider
				settings={umami}
				runtime={runtime}
				userId="account-id"
				serverUrl="https://ryot.example"
			>
				<Outlet />
			</AnalyticsProvider>
		),
	});
	const router = createRouter({
		history: createMemoryHistory({ initialEntries: ["/first"] }),
		routeTree: root.addChildren([
			createRoute({ path: "/first", component: TrackButton, getParentRoute: () => root }),
			createRoute({ path: "/items/$itemId", component: TrackButton, getParentRoute: () => root }),
		]),
	});
	render(<RouterProvider router={router} />);
	return { sent, router };
};

const summary = (sent: readonly Sent[]) =>
	sent.map(({ type, event }) => ({ type, url: event.url, name: event.name }));

describe("AnalyticsProvider", () => {
	it.live(
		"identifies the account and records page views and named events by route template",
		() =>
			Effect.gen(function* () {
				const { sent, router } = mount(settings);
				yield* Effect.promise(() => waitFor(() => expect(sent).toHaveLength(2)));
				yield* Effect.promise(() => act(() => router.navigate({ href: "/items/item-42" })));
				fireEvent.click(yield* Effect.promise(() => screen.findByRole("button")));
				yield* Effect.promise(() => waitFor(() => expect(sent).toHaveLength(4)));
				expect(summary(sent)).toEqual([
					{ type: "event", url: "/first", name: undefined },
					{ url: "/first", name: undefined, type: "identify" },
					{ type: "event", name: undefined, url: "/items/$itemId" },
					{ type: "event", url: "/items/$itemId", name: "Create Backup" },
				]);
				expect(sent.every((item) => item.distinctId === "account-id")).toBe(true);
			}),
		testTimeout,
	);

	it.live(
		"sends nothing when the server reports no analytics destination",
		() =>
			Effect.gen(function* () {
				const { sent } = mount(undefined);
				fireEvent.click(yield* Effect.promise(() => screen.findByRole("button")));
				expect(sent).toEqual([]);
			}),
		testTimeout,
	);
});
