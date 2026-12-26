import { afterEach, describe, expect } from "bun:test";

import { testText } from "@ryot-io/kernel-messages/testing";
import type { RyotClientAdapter } from "@ryot-io/plugin-client-sdk";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { bindTestRequest } from "@ryot-io/ryotql-recipes/test-utils";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, getAllByRole, queryByRole, waitFor } from "@testing-library/dom";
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
	error: mediaCursorPageError(testMediaText, "episodes"),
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
const [FIRST_NEXT_UP] = decodeEpisodicEpisodePage({ episodes: FIRST_PAGE }).items;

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
		"keeps an opened episode's dialog on it when next up moves on",
		() =>
			Effect.gen(function* () {
				const { adapter } = pagingAdapter();
				const view = mountRyotClient(adapter, <Pages nextUp={FIRST_NEXT_UP} />);
				yield* Effect.promise(() => flushRyotClient());
				yield* Effect.promise(() =>
					waitFor(() => expect(view.container.textContent).toContain("Next up")),
				);

				const [nextUp] = getAllByRole(view.container, "button", { name: "Open Nine" });
				expect(nextUp).toBeDefined();
				fireEvent.click(nextUp ?? view.container);
				for (const next of [SUMMARY_NEXT_UP, null]) {
					view.rerender(<Pages nextUp={next} />);
					expect(queryByRole(document.body, "dialog", { name: "Nine" })).not.toBeNull();
				}
				view.unmount();
			}),
		testTimeout,
	);
});
