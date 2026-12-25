import { expect } from "bun:test";

import { RyotClientError } from "@ryot-io/plugin-client-sdk";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, getAllByRole, getByRole, queryByRole, waitFor } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";

import { fixtureLogger } from "../../tests/client/flat-media/schema-fixture";
import {
	decodeFlatSummary,
	fixtureSummaryRecipe,
} from "../../tests/client/flat-media/summary-fixture";
import { clickRyotElement, mountRyotClient } from "../../tests/client/test-support";
import { MediaExternalLink } from "./primitives";
import { MediaSummaryHeader } from "./summary-header";
import type { MediaSummaryHeaderDetail } from "./summary-state";

const headerDetail: MediaSummaryHeaderDetail = {
	tags: [],
	facts: [],
	links: [],
	identityDetail: undefined,
	rail: { logActivity: undefined },
};

it.live(
	"keeps the header preview plain, expands formatting and spoilers, and opens links through the capability",
	() =>
		Effect.gen(function* () {
			const opened: string[] = [];
			const media = decodeFlatSummary(fixtureSummaryRecipe, {
				image: null,
				description:
					"**Readable** *summary* [source](https://example.test). :spoiler[Hidden ending]",
			});
			const mounted = mountRyotClient(
				{
					manageReminders: () => Effect.succeed({ kind: "cancelled" }),
					openExternalLink: ({ url }) =>
						Effect.sync(() => {
							opened.push(url);
							return { outcome: "success" };
						}),
				},
				<MediaSummaryHeader
					media={media}
					compact={false}
					detail={headerDetail}
					artwork={{ aspect: "portrait" }}
				/>,
			);
			try {
				expect(queryByRole(mounted.container, "button", { name: "Reminders" })).toBeNull();
				clickRyotElement(getByRole(mounted.container, "button", { name: "More actions" }));
				expect(getByRole(document.body, "menuitem", { name: "Reminders" })).toBeDefined();
				clickRyotElement(getByRole(document.body, "menuitem", { name: "Reminders" }));
				const preview = mounted.container.querySelector(".line-clamp-3");
				expect(preview?.textContent).toBe("Readable summary source.");
				expect(mounted.container.textContent).not.toContain("Hidden ending");
				clickRyotElement(getByRole(mounted.container, "button", { name: "More" }));
				expect(mounted.container.querySelector("strong")?.textContent).toBe("Readable");
				clickRyotElement(getByRole(mounted.container, "button", { name: "Show spoiler" }));
				expect(
					getByRole(mounted.container, "button", { name: "Hide spoiler" }).getAttribute(
						"aria-expanded",
					),
				).toBe("true");
				clickRyotElement(getByRole(mounted.container, "link", { name: "source" }));
				yield* Effect.promise(() =>
					waitFor(() => expect(opened).toEqual(["https://example.test"])),
				);
				clickRyotElement(getByRole(mounted.container, "button", { name: "Less" }));
				expect(mounted.container.querySelector(".line-clamp-3")?.textContent).toBe(
					"Readable summary source.",
				);
			} finally {
				mounted.unmount();
			}
		}),
	testTimeout,
);

it.live("withholds the canonical poster while localized artwork is pending", () =>
	Effect.sync(() => {
		const media = decodeFlatSummary(fixtureSummaryRecipe, {
			translationStatus: { state: "idle", availability: "missing" },
		});
		const header = (value: typeof media) => (
			<MediaSummaryHeader
				media={value}
				compact={false}
				detail={headerDetail}
				artwork={{ aspect: "portrait" }}
			/>
		);
		const mounted = mountRyotClient({}, header(media));
		try {
			expect(mounted.container.querySelector("header img")).toBeNull();
			const url = "https://images.test/cover-fr.jpg";
			mounted.rerender(
				header({
					...media,
					image: { url, type: "remote", purpose: "cover" },
					translationStatus: { state: "succeeded", availability: "complete" },
				}),
			);
			expect(mounted.container.querySelector("header img")?.getAttribute("src")).toBe(url);
		} finally {
			mounted.unmount();
		}
	}),
);

it.live(
	"preserves external link hrefs, intercepts normal and middle activation, and surfaces launch errors",
	() =>
		Effect.gen(function* () {
			const opened: string[] = [];
			const mounted = mountRyotClient(
				{
					openExternalLink: ({ url }) =>
						Effect.gen(function* () {
							opened.push(url);
							return yield* new RyotClientError({ reason: "unsupported-capability" });
						}),
				},
				<MediaExternalLink label="Website" href="https://example.test" />,
			);
			try {
				const link = getByRole(mounted.container, "link", { name: "Website" });
				expect(link.getAttribute("href")).toBe("https://example.test");
				expect(link.hasAttribute("target")).toBe(false);
				expect(fireEvent.click(link)).toBe(false);
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(getByRole(mounted.container, "alert").textContent).toBe(
							"Couldn't open link. Try again.",
						),
					),
				);
				fireEvent(link, new MouseEvent("auxclick", { button: 1, bubbles: true, cancelable: true }));
				yield* Effect.promise(() =>
					waitFor(() => expect(opened).toEqual(["https://example.test", "https://example.test"])),
				);
			} finally {
				mounted.unmount();
			}
		}),
	testTimeout,
);

const menuLabels = (container: HTMLElement) => {
	clickRyotElement(getByRole(container, "button", { name: "More actions" }));
	return getAllByRole(document.body, "menuitem").map((item) => item.textContent);
};

it.live.each([
	{
		state: "untracked",
		buttons: ["Mark as watched", "Add to backlog"],
		menu: ["Log activity", "Rate or review", "Change collections", "Owned copies"],
	},
	{
		state: "complete",
		buttons: ["Watched again", "Rate or review"],
		menu: ["Log activity", "Change collections", "Owned copies"],
	},
] as const)(
	"leads a $state movie with two buttons and keeps the rest in the menu",
	({ menu, state, buttons }) =>
		Effect.sync(() => {
			const media = decodeFlatSummary(fixtureSummaryRecipe, { state, schemaSlug: "movie" });
			const mounted = mountRyotClient(
				{},
				<MediaSummaryHeader
					media={media}
					compact={false}
					artwork={{ aspect: "portrait" }}
					detail={{
						...headerDetail,
						rail: { ownable: true, markable: media, logActivity: fixtureLogger },
					}}
				/>,
			);
			try {
				for (const name of buttons) {
					expect(getByRole(mounted.container, "button", { name })).toBeDefined();
				}
				const labels = menuLabels(mounted.container);
				expect(labels.slice(0, menu.length)).toEqual([...menu]);
				expect(labels.at(-1)).toBe("Delete your data…");
			} finally {
				mounted.unmount();
			}
		}),
	testTimeout,
);
