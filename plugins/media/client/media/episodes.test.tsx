import { afterEach, describe, expect } from "bun:test";

import { testText } from "@ryot-app/kernel-messages/testing";
import { type RyotClientAdapter, RyotClientError } from "@ryot-app/plugin-client-sdk";
import { Effect } from "@ryot-app/plugin-client-sdk/effect";
import { bindTestRequest } from "@ryot-app/ryotql-recipes/test-utils";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { fireEvent, waitFor } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";

import {
	decodeEpisodicEpisodePage,
	EPISODIC_FIXTURE_LOG,
	EPISODIC_FIXTURE_RENDER,
	episodicEpisode,
	episodicEpisodePageData,
	episodicFixtureEpisodesQuery,
} from "../../tests/client/episodic/episodes-fixture";
import type { EpisodicFixtureEpisode } from "../../tests/client/episodic/recipes";
import { flushRyotClient, mountRyotClient } from "../../tests/client/test-support";
import { testMediaText } from "../../tests/client/test-text";
import { rowsPagination } from "../../tests/ryotql-test-utils";
import { mediaCursorPageError } from "./cursor-page-state";
import { MediaEpisodePages, type MediaEpisodePagesCopy } from "./episodes";

const COPY: MediaEpisodePagesCopy = {
	empty: "No episodes have been recorded yet.",
	error: (state) => mediaCursorPageError(testMediaText, { state, kind: "episodes" }),
	loading: {
		title: testText("Loading episodes..."),
		detail: testText("Fetching this feed's episodes."),
	},
};

const FIRST_PAGE = [
	episodicEpisode({ name: "Nine", id: "episode-9", episodeNumber: 9, state: "untracked" }),
	episodicEpisode({ name: "Eight", id: "episode-8", episodeNumber: 8, state: "complete" }),
];

const SECOND_PAGE = [
	episodicEpisode({ name: "Seven", id: "episode-7", episodeNumber: 7, state: "untracked" }),
];

const [SUMMARY_NEXT_UP] = decodeEpisodicEpisodePage({ episodes: SECOND_PAGE }).items;

function Pages(props: { readonly nextUp?: null | EpisodicFixtureEpisode }) {
	return (
		<MediaEpisodePages
			compact
			copy={COPY}
			editable={false}
			safeAreaTop={12}
			entityId="parent-1"
			containerId="parent-1"
			log={EPISODIC_FIXTURE_LOG}
			nextUp={props.nextUp ?? null}
			render={EPISODIC_FIXTURE_RENDER}
			query={episodicFixtureEpisodesQuery}
		/>
	);
}

const loadMore = (container: HTMLElement) =>
	Array.from(container.querySelectorAll("button")).find(
		(button) => button.textContent === "Load more",
	);

const pagingAdapter = () => {
	const documents: unknown[] = [];
	const adapter: Partial<RyotClientAdapter> = {
		query: (request) => {
			const document = bindTestRequest(request);
			documents.push(document);
			return Effect.succeed(
				rowsPagination(document, "episodes")?.after === "cursor-1"
					? episodicEpisodePageData({ episodes: SECOND_PAGE })
					: episodicEpisodePageData({ episodes: FIRST_PAGE, nextCursor: "cursor-1" }),
			);
		},
	};
	return { adapter, documents };
};

afterEach(() => {
	document.body.innerHTML = "";
});

describe("media episode pages", () => {
	it.live(
		"leads the first page with the summary's next up even when no loaded page holds it",
		() =>
			Effect.gen(function* () {
				const { adapter, documents } = pagingAdapter();
				const view = mountRyotClient(adapter, <Pages nextUp={SUMMARY_NEXT_UP} />);
				yield* Effect.promise(() => flushRyotClient());

				yield* Effect.promise(() =>
					waitFor(() => expect(view.container.textContent).toContain("Nine")),
				);
				expect(view.container.textContent).toContain("Eight");
				expect(view.container.textContent).toContain("Next up");
				expect(view.container.textContent).toContain("Seven");
				expect(documents).toHaveLength(1);
				expect(loadMore(view.container)).not.toBeUndefined();
				view.unmount();
			}),
		testTimeout,
	);

	it.live(
		"renders no next up card without a summary next up",
		() =>
			Effect.gen(function* () {
				const { adapter } = pagingAdapter();
				const view = mountRyotClient(adapter, <Pages />);
				yield* Effect.promise(() => flushRyotClient());

				yield* Effect.promise(() =>
					waitFor(() => expect(view.container.textContent).toContain("Nine")),
				);
				expect(view.container.textContent).not.toContain("Next up");
				view.unmount();
			}),
		testTimeout,
	);

	it.live(
		"appends the next page without refetching the pages already on screen",
		() =>
			Effect.gen(function* () {
				const { adapter, documents } = pagingAdapter();
				const view = mountRyotClient(adapter, <Pages />);
				yield* Effect.promise(() => flushRyotClient());
				yield* Effect.promise(() =>
					waitFor(() => expect(view.container.textContent).toContain("Nine")),
				);

				const control = loadMore(view.container);
				if (control === undefined) {
					throw new Error("Expected the load more control");
				}
				fireEvent.click(control);
				yield* Effect.promise(() => flushRyotClient());

				yield* Effect.promise(() =>
					waitFor(() => expect(view.container.textContent).toContain("Seven")),
				);
				expect(view.container.textContent).toContain("Nine");
				expect(documents).toHaveLength(2);
				expect(loadMore(view.container)).toBeUndefined();
				view.unmount();
			}),
		testTimeout,
	);

	it.live(
		"explains an empty feed and keeps the control away from a single page",
		() =>
			Effect.gen(function* () {
				const view = mountRyotClient(
					{ query: () => Effect.succeed(episodicEpisodePageData({ episodes: [] })) },
					<Pages />,
				);
				yield* Effect.promise(() => flushRyotClient());

				yield* Effect.promise(() =>
					waitFor(() =>
						expect(view.container.textContent).toContain("No episodes have been recorded yet."),
					),
				);
				expect(loadMore(view.container)).toBeUndefined();
				view.unmount();
			}),
		testTimeout,
	);

	it.live(
		"keeps a page failure behind stable copy",
		() =>
			Effect.gen(function* () {
				const view = mountRyotClient(
					{ query: () => Effect.fail(new RyotClientError({ reason: "transport" })) },
					<Pages />,
				);
				yield* Effect.promise(() => flushRyotClient());

				yield* Effect.promise(() =>
					waitFor(() =>
						expect(view.container.textContent).toContain("Unable to load these episodes"),
					),
				);
				view.unmount();
			}),
		testTimeout,
	);
});
