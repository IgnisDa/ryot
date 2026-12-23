import { afterEach, describe, expect } from "bun:test";

import {
	disposePluginBridges,
	mountPluginPage,
	pluginContributor,
	routeLocation,
	savedViewPageContext,
} from "@ryot-io/plugin-client-sdk/testing";
import { DateTime, Effect } from "@ryot-io/plugin-kit/effect";
import { requireInlineDocument } from "@ryot-io/ryotql-recipes/test-utils";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, screen, waitFor, within } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";
import { act } from "react";

import { PLUGIN_PACKAGE_ID } from "../../../shared/plugin-identity";
import { reportingSelectionResponse } from "../../../tests/client/analytics-fixture";
import { mediaMessages } from "../../../tests/client/test-support";
import ShortVideosPage from "./screen";

afterEach(disposePluginBridges);

const today = DateTime.formatIsoDateUtc(DateTime.nowUnsafe());
const aggregate = (items: readonly Record<string, number | string>[]) => ({
	items,
	type: "aggregate" as const,
	pageInfo: { limit: 100, hasMore: false, nextCursor: null },
});

const openPage = (days: readonly { app: string; date: string; count: number }[]) => {
	const answered = new Set<string>();
	const page = mountPluginPage(ShortVideosPage, {
		entitlements: [],
		catalogs: [mediaMessages("media-owner")],
		location: routeLocation("/v/short-videos"),
		page: {
			...savedViewPageContext({
				settings: {},
				savedViewId: "short-videos",
				dataSources: { queries: {} },
				rendererName: "short-videos",
				view: { icon: "smartphone", name: "Short videos" },
			}),
			contributors: [
				pluginContributor({ name: "Media", pluginId: "media-owner", packageId: PLUGIN_PACKAGE_ID }),
			],
		},
	});
	const answer = () => {
		for (const { request, requestId } of page.queryRequests()) {
			if (answered.has(requestId)) {
				continue;
			}
			answered.add(requestId);
			const { queries } = requireInlineDocument(request);
			const data = {
				days: aggregate(days),
				previous: aggregate([]),
				selection: reportingSelectionResponse(request.arguments ?? {}),
				current: aggregate(days.map(({ date, count }) => ({ count, at: date }))),
				apps: aggregate([...new Set(days.map(({ app }) => app))].map((app) => ({ app, count: 1 }))),
			};
			page.replyQuery(requestId, {
				outcome: "success",
				response: {
					data: Object.fromEntries(
						Object.entries(data).filter(([key]) => Object.keys(queries).includes(key)),
					),
				},
			});
		}
	};
	const shown = <Found,>(find: () => Found) =>
		Effect.promise(() =>
			waitFor(() => {
				answer();
				return find();
			}),
		);
	return { page, shown };
};

const submitted = (page: ReturnType<typeof mountPluginPage>) =>
	page
		.clientMessages()
		.flatMap((message) => (message.type === "background-operation-request" ? [message.input] : []));

const click = (element: HTMLElement) =>
	act(() => {
		fireEvent.click(element);
	});

describe("short videos page", () => {
	it.live(
		"changes the count of a day from its row",
		() =>
			Effect.gen(function* () {
				const { page, shown } = openPage([
					{ count: 12, date: today, app: "TikTok" },
					{ count: 30, date: today, app: "YouTube" },
				]);
				const table = yield* shown(() => screen.getByRole("table", { name: "Each day" }));
				const [, tiktok] = within(table).getAllByRole("row");
				assert(tiktok);
				click(within(tiktok).getByRole("button", { name: /^Edit TikTok/ }));
				const dialog = yield* shown(() => screen.getByRole("dialog"));
				fireEvent.change(within(dialog).getByLabelText("Total for the day"), {
					target: { value: "15" },
				});
				click(within(dialog).getByRole("button", { name: "Save" }));
				yield* shown(() => within(dialog).getByRole("button", { name: "Saving…" }));
				act(() => {
					fireEvent.keyDown(within(dialog).getByLabelText("Total for the day"), { key: "Enter" });
				});
				yield* Effect.promise(() => act(() => Promise.resolve()));
				yield* shown(() =>
					expect(submitted(page)).toEqual([{ count: 15, date: today, app: "TikTok" }]),
				);
			}),
		testTimeout,
	);

	it.live(
		"deletes a day by setting its count to zero",
		() =>
			Effect.gen(function* () {
				const { page, shown } = openPage([{ count: 12, date: today, app: "TikTok" }]);
				click(yield* shown(() => screen.getByRole("button", { name: /^Delete TikTok/ })));
				const dialog = yield* shown(() => screen.getByRole("alertdialog"));
				click(within(dialog).getByRole("button", { name: "Delete count" }));
				yield* shown(() =>
					expect(submitted(page)).toEqual([{ count: 0, date: today, app: "TikTok" }]),
				);
			}),
		testTimeout,
	);

	it.live(
		"says which count a new one replaces when the day already has one",
		() =>
			Effect.gen(function* () {
				const { shown } = openPage([{ count: 12, date: today, app: "TikTok" }]);
				yield* shown(() => screen.getByRole("table", { name: "Each day" }));
				click(screen.getByRole("button", { name: "Log short videos" }));
				const dialog = yield* shown(() => screen.getByRole("dialog"));
				expect(within(dialog).queryByText(/^Replaces/)).toBeNull();
				const app = within(dialog).getByLabelText("App");
				fireEvent.change(app, { target: { value: "TikTok" } });
				fireEvent.keyDown(app, { key: "Enter" });
				yield* shown(() => within(dialog).getByText("Replaces the 12 videos already logged"));
			}),
		testTimeout,
	);
});
