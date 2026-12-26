import { expect } from "bun:test";

import { RyotClientError } from "@ryot-io/plugin-client-sdk";
import { createTestBackgroundSubmissions } from "@ryot-io/plugin-client-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { anyOf } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import {
	fireEvent,
	getByLabelText,
	getByRole,
	queryByRole,
	waitFor,
	within,
} from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";
import { Deferred } from "effect";
import { act } from "react";

import {
	decodeFlatSummary,
	fixtureSummaryRecipe,
} from "../../tests/client/flat-media/summary-fixture";
import { clickRyotElement, mountRyotClient, pressRyotKey } from "../../tests/client/test-support";
import { mediaActivityLogger } from "./activity-log/state";
import { MediaReviewLink } from "./review";
import { MediaSummaryHeader, RateRequestedContext } from "./summary-header";

const input = (element: HTMLElement, value: string) =>
	act(() => {
		fireEvent.change(element, { target: { value } });
	});

it.live(
	"opens from the header, hands one review to the shell, blocks duplicates and closes on acceptance",
	() =>
		Effect.gen(function* () {
			const release = yield* Deferred.make<void>();
			const requests: unknown[] = [];
			const mounted = mountRyotClient(
				{
					...createTestBackgroundSubmissions().adapter,
					submitBackground: (request) =>
						Effect.gen(function* () {
							requests.push(request);
							yield* Deferred.await(release);
							return "submission-1";
						}),
				},
				<MediaSummaryHeader
					compact
					artwork={{ aspect: "portrait" }}
					media={decodeFlatSummary(fixtureSummaryRecipe)}
					detail={{
						tags: [],
						facts: [],
						links: [],
						identityDetail: undefined,
						rail: { logActivity: mediaActivityLogger("movie", { verb: "watch", kind: "movie" }) },
					}}
				/>,
			);
			try {
				const trigger = getByRole(mounted.container, "button", { name: "Rate or review" });
				clickRyotElement(trigger);
				const dialog = yield* Effect.promise(() =>
					waitFor(() => getByRole(document.body, "dialog", { name: "Rate or review" })),
				);
				expect(within(dialog).getByRole("form", { name: "Rate or review" }).tagName).toBe("DIV");
				const save = within(dialog).getByRole("button", { name: "Save review" });
				expect(save.getAttribute("type")).toBe("button");
				expect(save.hasAttribute("disabled")).toBe(true);
				input(getByLabelText(dialog, "Review (optional)"), "   ");
				expect(save.hasAttribute("disabled")).toBe(true);
				input(getByLabelText(dialog, "Review (optional)"), "  Great ending  ");
				input(getByLabelText(dialog, "Rating (out of 100, optional)"), "101");
				expect(save.hasAttribute("disabled")).toBe(true);
				input(getByLabelText(dialog, "Rating (out of 100, optional)"), "82");
				clickRyotElement(within(dialog).getByRole("switch", { name: "Contains spoilers" }));
				clickRyotElement(save);
				yield* Effect.promise(() => waitFor(() => expect(requests).toHaveLength(1)));
				expect(save.hasAttribute("disabled")).toBe(true);
				clickRyotElement(save);
				pressRyotKey("Escape");
				expect(queryByRole(document.body, "dialog")).not.toBeNull();
				expect(requests).toEqual([
					{
						packageId: "ryot/media",
						submittedAt: anyOf(String),
						slug: "media-review-create",
						idempotencyKey: anyOf(String),
						label: { key: "review.saved", params: { name: "", named: "no", kind: "review" } },
						input: { rating: 82, isSpoiler: true, entityId: "media-1", text: "Great ending" },
					},
				]);
				yield* Deferred.succeed(release, undefined);
				yield* Effect.promise(() =>
					waitFor(() => expect(queryByRole(document.body, "dialog")).toBeNull()),
				);
				clickRyotElement(trigger);
				const reopened = yield* Effect.promise(() =>
					waitFor(() => getByRole(document.body, "dialog")),
				);
				expect(getByLabelText(reopened, "Review (optional)")).toHaveProperty("value", "");
			} finally {
				mounted.unmount();
			}
		}),
	testTimeout,
);

it.live(
	"opens the rating form an address asks for and takes the request out of the address",
	() =>
		Effect.gen(function* () {
			const searches: unknown[] = [];
			const mounted = mountRyotClient(
				{
					...createTestBackgroundSubmissions().adapter,
					navigatePageSearch: (mode, update) => searches.push({ mode, update }),
				},
				<RateRequestedContext value>
					<MediaSummaryHeader
						compact
						artwork={{ aspect: "portrait" }}
						media={decodeFlatSummary(fixtureSummaryRecipe)}
						detail={{
							tags: [],
							facts: [],
							links: [],
							identityDetail: undefined,
							rail: { logActivity: undefined },
						}}
					/>
				</RateRequestedContext>,
			);
			try {
				yield* Effect.promise(() =>
					waitFor(() => getByRole(document.body, "dialog", { name: "Rate or review" })),
				);
				expect(searches).toEqual([{ mode: "replace", update: { rate: null } }]);
			} finally {
				mounted.unmount();
			}
		}),
	testTimeout,
);

it.live(
	"saves with Enter in the rating field without submitting a native form",
	() =>
		Effect.gen(function* () {
			const requests: unknown[] = [];
			const mounted = mountRyotClient(
				{
					...createTestBackgroundSubmissions().adapter,
					submitBackground: (request) =>
						Effect.sync(() => {
							requests.push(request);
							return "submission-1";
						}),
				},
				<MediaReviewLink entityId="media-1" />,
			);
			try {
				clickRyotElement(getByRole(mounted.container, "button", { name: "Rate or review" }));
				const dialog = yield* Effect.promise(() =>
					waitFor(() => getByRole(document.body, "dialog")),
				);
				const text = getByLabelText(dialog, "Review (optional)");
				input(text, "Thoughts");
				act(() => {
					fireEvent.keyDown(text, { key: "Enter" });
				});
				expect(requests).toEqual([]);
				const rating = getByLabelText(dialog, "Rating (out of 100, optional)");
				input(rating, "80");
				act(() => {
					fireEvent.keyDown(rating, { key: "Enter" });
				});
				yield* Effect.promise(() =>
					waitFor(() => expect(queryByRole(document.body, "dialog")).toBeNull()),
				);
				expect(requests).toEqual([
					{
						packageId: "ryot/media",
						submittedAt: anyOf(String),
						slug: "media-review-create",
						idempotencyKey: anyOf(String),
						input: { rating: 80, text: "Thoughts", isSpoiler: false, entityId: "media-1" },
						label: { key: "review.saved", params: { name: "", named: "no", kind: "review" } },
					},
				]);
			} finally {
				mounted.unmount();
			}
		}),
	testTimeout,
);

it.live(
	"saves a zero rating without text and keeps spoiler controls hidden",
	() =>
		Effect.gen(function* () {
			const background = createTestBackgroundSubmissions();
			const mounted = mountRyotClient(background.adapter, <MediaReviewLink entityId="media-1" />);
			try {
				clickRyotElement(getByRole(mounted.container, "button", { name: "Rate or review" }));
				const dialog = yield* Effect.promise(() =>
					waitFor(() => getByRole(document.body, "dialog")),
				);
				const rating = getByLabelText(dialog, "Rating (out of 100, optional)");
				yield* Effect.promise(() =>
					waitFor(() => expect(document.activeElement === rating).toBe(true)),
				);
				expect(queryByRole(dialog, "switch", { name: "Contains spoilers" })).toBeNull();
				input(getByLabelText(dialog, "Review (optional)"), "   ");
				input(rating, "0");
				clickRyotElement(getByRole(dialog, "button", { name: "Save review" }));
				yield* Effect.promise(() => waitFor(() => expect(background.requests).toHaveLength(1)));
				expect(background.requests[0]).toMatchObject({
					slug: "media-review-create",
					input: { rating: 0, text: null, isSpoiler: false, entityId: "media-1" },
				});
			} finally {
				mounted.unmount();
			}
		}),
	testTimeout,
);

for (const invalidRating of ["not a number", "1e", "-1", "101", "82.5"]) {
	it.live(
		`shows an inline error and blocks saving the invalid rating ${invalidRating}`,
		() =>
			Effect.gen(function* () {
				const requests: unknown[] = [];
				const mounted = mountRyotClient(
					{
						...createTestBackgroundSubmissions().adapter,
						submitBackground: (request) =>
							Effect.sync(() => {
								requests.push(request);
								return "submission-1";
							}),
					},
					<MediaReviewLink entityId="media-1" />,
				);
				try {
					clickRyotElement(getByRole(mounted.container, "button", { name: "Rate or review" }));
					const dialog = yield* Effect.promise(() =>
						waitFor(() => getByRole(document.body, "dialog")),
					);
					input(getByLabelText(dialog, "Review (optional)"), "Thoughts");
					const rating = getByLabelText(dialog, "Rating (out of 100, optional)");
					input(rating, invalidRating);
					expect(rating).toHaveProperty("value", invalidRating);
					expect(getByRole(dialog, "alert").textContent).toBe(
						"Enter a whole number from 0 to 100.",
					);
					expect(rating.getAttribute("aria-describedby")).toBe(getByRole(dialog, "alert").id);
					expect(rating.getAttribute("aria-invalid")).toBe("true");
					const save = within(dialog).getByRole("button", { name: "Save review" });
					expect(save.hasAttribute("disabled")).toBe(true);
					clickRyotElement(save);
					act(() => {
						fireEvent.keyDown(rating, { key: "Enter" });
					});
					expect(requests).toEqual([]);
					input(rating, "0");
					expect(queryByRole(dialog, "alert")).toBeNull();
					expect(rating.getAttribute("aria-invalid")).toBe("false");
					clickRyotElement(save);
					yield* Effect.promise(() =>
						waitFor(() => expect(queryByRole(document.body, "dialog")).toBeNull()),
					);
					expect(requests).toEqual([
						{
							packageId: "ryot/media",
							submittedAt: anyOf(String),
							slug: "media-review-create",
							idempotencyKey: anyOf(String),
							input: { rating: 0, text: "Thoughts", isSpoiler: false, entityId: "media-1" },
							label: { key: "review.saved", params: { name: "", named: "no", kind: "review" } },
						},
					]);
				} finally {
					mounted.unmount();
				}
			}),
		testTimeout,
	);
}

it.live(
	"keeps the draft and allows another try when the shell refuses the review",
	() =>
		Effect.gen(function* () {
			const requests: unknown[] = [];
			const mounted = mountRyotClient(
				{
					...createTestBackgroundSubmissions().adapter,
					submitBackground: (request) =>
						Effect.gen(function* () {
							requests.push(request);
							if (requests.length === 1) {
								return yield* new RyotClientError({ reason: "operation-failed" });
							}
							return "submission-2";
						}),
				},
				<MediaReviewLink entityId="creator-1" />,
			);
			try {
				clickRyotElement(getByRole(mounted.container, "button", { name: "Rate or review" }));
				const dialog = yield* Effect.promise(() =>
					waitFor(() => getByRole(document.body, "dialog")),
				);
				input(getByLabelText(dialog, "Review (optional)"), "Thoughts");
				clickRyotElement(within(dialog).getByRole("button", { name: "Save review" }));
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(getByRole(dialog, "alert").textContent).toContain("Couldn't save your review"),
					),
				);
				expect(getByLabelText(dialog, "Review (optional)")).toHaveProperty("value", "Thoughts");
				clickRyotElement(within(dialog).getByRole("button", { name: "Save review" }));
				yield* Effect.promise(() =>
					waitFor(() => expect(queryByRole(document.body, "dialog")).toBeNull()),
				);
				expect(requests).toEqual(
					[1, 2].map(() => ({
						packageId: "ryot/media",
						submittedAt: anyOf(String),
						slug: "media-review-create",
						idempotencyKey: anyOf(String),
						label: { key: "review.saved", params: { name: "", named: "no", kind: "review" } },
						input: { rating: null, text: "Thoughts", isSpoiler: false, entityId: "creator-1" },
					})),
				);
			} finally {
				mounted.unmount();
			}
		}),
	testTimeout,
);
