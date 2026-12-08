import { expect } from "bun:test";

import { createRyotQuery, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { createTestBackgroundSubmissions } from "@ryot-io/plugin-client-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { anyOf } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, getByRole, queryByRole, waitFor } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";

import {
	decodeFlatSummary,
	fixtureSummaryRecipe,
} from "../../tests/client/flat-media/summary-fixture";
import { clickRyotElement, mountRyotClient } from "../../tests/client/test-support";
import { MediaSummaryHeader } from "./summary-header";
import type { MediaEntitySummaryValue } from "./summary-state";

function Header(props: { readonly media: MediaEntitySummaryValue }) {
	return (
		<MediaSummaryHeader
			compact={false}
			media={props.media}
			settled={undefined}
			artwork={{ aspect: "poster" }}
			detail={{
				chips: [],
				facts: [],
				links: [],
				identityDetail: undefined,
				rail: { logActivity: undefined },
			}}
		/>
	);
}

/** Opens the header's More menu and returns one of its items. */
const menuItem = (container: HTMLElement, name: string) => {
	if (queryByRole(document.body, "menu") === null) {
		clickRyotElement(getByRole(container, "button", { name: "More actions" }));
	}
	return getByRole(document.body, "menuitem", { name });
};

const closeMenu = () => fireEvent.keyDown(getByRole(document.body, "menu"), { key: "Escape" });

const monitoringRequest = (enable: boolean) => ({
	packageId: "ryot/media",
	submittedAt: anyOf(String),
	idempotencyKey: anyOf(String),
	input: { entityIds: ["media-1"] },
	label: { key: enable ? "monitoring.started" : "monitoring.stopped" },
	slug: enable ? "media-monitoring-enable" : "media-monitoring-disable",
});

it.live(
	"enables and disables monitoring optimistically from the More menu",
	() =>
		Effect.gen(function* () {
			let monitored = false;
			const background = createTestBackgroundSubmissions();
			const query = createRyotQuery(() =>
				Effect.sync(() =>
					decodeFlatSummary(fixtureSummaryRecipe, { schemaSlug: "movie", isMonitored: monitored }),
				),
			);
			function View() {
				const result = useRyotQuery(query);
				return result.data === undefined ? null : <Header media={result.data} />;
			}
			const mounted = mountRyotClient(background.adapter, <View />);
			const commit = (attempt: number, enable: boolean) =>
				Effect.gen(function* () {
					monitored = enable;
					background.settle(`submission-${attempt}`, { status: "succeeded" });
					yield* mounted.client.mutationCompleted.refresh;
				});
			try {
				yield* Effect.promise(() => mounted.advance(0));
				clickRyotElement(menuItem(mounted.container, "Monitor"));
				yield* Effect.promise(() => waitFor(() => expect(background.requests).toHaveLength(1)));
				expect(background.requests).toEqual<unknown>([monitoringRequest(true)]);
				expect(menuItem(mounted.container, "Stop monitoring")).toBeDefined();
				closeMenu();
				yield* commit(1, true);
				expect(menuItem(mounted.container, "Stop monitoring")).toBeDefined();

				clickRyotElement(getByRole(document.body, "menuitem", { name: "Stop monitoring" }));
				yield* Effect.promise(() => waitFor(() => expect(background.requests).toHaveLength(2)));
				expect(background.requests[1]).toEqual<unknown>(monitoringRequest(false));
				expect(menuItem(mounted.container, "Monitor")).toBeDefined();
				closeMenu();
				yield* commit(2, false);
				expect(menuItem(mounted.container, "Monitor")).toBeDefined();
			} finally {
				mounted.unmount();
			}
		}),
	testTimeout,
);

it.live(
	"rolls monitoring back visibly when the shell reports a failure",
	() =>
		Effect.gen(function* () {
			const background = createTestBackgroundSubmissions();
			const mounted = mountRyotClient(
				background.adapter,
				<Header media={decodeFlatSummary(fixtureSummaryRecipe, { schemaSlug: "movie" })} />,
			);
			try {
				clickRyotElement(menuItem(mounted.container, "Monitor"));
				yield* Effect.promise(() => waitFor(() => expect(background.requests).toHaveLength(1)));
				expect(menuItem(mounted.container, "Stop monitoring")).toBeDefined();
				closeMenu();
				background.settle("submission-1", {
					status: "failed",
					reason: "operation-rejected",
					message: { namespace: "media", key: "monitoring.provider-required" },
				});
				expect(getByRole(mounted.container, "alert").textContent).toBe(
					"Couldn't change monitoring. Try again.",
				);
				clickRyotElement(menuItem(mounted.container, "Monitor"));
				yield* Effect.promise(() => waitFor(() => expect(background.requests).toHaveLength(2)));
				expect(queryByRole(mounted.container, "alert")).toBeNull();
			} finally {
				mounted.unmount();
			}
		}),
	testTimeout,
);

it("hides monitoring for media without a provider", () => {
	const mounted = mountRyotClient(
		{},
		<Header media={decodeFlatSummary(fixtureSummaryRecipe, { providerName: null })} />,
	);
	try {
		clickRyotElement(getByRole(mounted.container, "button", { name: "More actions" }));
		expect(queryByRole(document.body, "menuitem", { name: "Monitor" })).toBeNull();
	} finally {
		mounted.unmount();
	}
});
