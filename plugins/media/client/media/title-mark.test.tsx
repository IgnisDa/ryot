import { expect } from "bun:test";

import { type RyotClientAdapter, RyotClientError } from "@ryot-io/plugin-client-sdk";
import { createTestBackgroundSubmissions } from "@ryot-io/plugin-client-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, getByRole, queryAllByRole, queryByRole, waitFor } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";
import { act } from "react";

import { mediaActivityProfiles } from "../../shared/media-activity-profiles";
import { clickRyotElement, mountRyotClient } from "../../tests/client/test-support";
import { testMediaCopy } from "../../tests/client/test-text";
import type { MarkableTitle } from "./activity-log/title-mark";
import { TitleCardMenu, TitleCheck, TitleLeadActions } from "./title-mark";

const { book, show } = mediaActivityProfiles;

const severance: MarkableTitle = {
	id: "show-1",
	name: "Severance",
	airedEpisodes: 19,
	watchedEpisodes: 13,
	state: "in_progress",
	nextUp: { id: "s2e5", seasonNumber: 2, episodeNumber: 5 },
};

const novel: MarkableTitle = {
	pages: 576,
	id: "book-1",
	name: "Pet Sematary",
	state: "in_progress",
	position: { position: 120, unit: "pages" },
};

const bookMenu = (title: MarkableTitle) => <TitleCardMenu logger={book} title={title} />;

const eventually = (check: () => void) => Effect.promise(() => waitFor(check));

const mount = (
	children: Parameters<typeof mountRyotClient>[1],
	options: {
		readonly adapter?: Partial<RyotClientAdapter>;
		readonly accept?: (attempt: number) => Effect.Effect<string, RyotClientError>;
	} = {},
) => {
	const background = createTestBackgroundSubmissions(() => {
		const attempt = background.requests.length;
		return options.accept?.(attempt) ?? Effect.succeed(`submission-${attempt}`);
	});
	const view = mountRyotClient({ ...background.adapter, ...options.adapter }, children);
	return {
		view,
		background,
		entries: () => background.requests.map(({ input }) => input),
		button: (name: string) => getByRole<HTMLButtonElement>(view.container, "button", { name }),
	};
};

it.live(
	"marks the next episode once per press, and lets a refused mark be pressed again",
	() =>
		Effect.gen(function* () {
			const mounted = mount(<TitleCheck logger={show} title={severance} />, {
				accept: (attempt) =>
					attempt === 1
						? Effect.fail(new RyotClientError({ reason: "operation-failed" }))
						: Effect.succeed(`submission-${attempt}`),
			});
			const check = () => mounted.button("Mark S2 · E5 watched, Severance");
			try {
				clickRyotElement(check());
				yield* eventually(() =>
					expect(check().getAttribute("aria-description")).toBe("Couldn't save. Try again."),
				);
				clickRyotElement(check());
				yield* eventually(() => expect(mounted.background.requests).toHaveLength(2));
				expect(check().disabled).toBe(true);
				expect(mounted.entries()[1]).toMatchObject({
					entry: { kind: "episodes", parentEntityId: "show-1", episodeEntityIds: ["s2e5"] },
				});
			} finally {
				mounted.view.unmount();
			}
		}),
	testTimeout,
);

it.live(
	"updates a book's page in place, and finishes it at the last page",
	() =>
		Effect.gen(function* () {
			const mounted = mount(
				<TitleLeadActions logger={book} title={novel} onLog={() => undefined} />,
			);
			const save = (page: string) => {
				clickRyotElement(mounted.button("Update page"));
				const field = getByRole<HTMLInputElement>(mounted.view.container, "textbox");
				act(() => {
					fireEvent.change(field, { target: { value: page } });
				});
				clickRyotElement(mounted.button("Save"));
			};
			try {
				save("134");
				yield* eventually(() => expect(mounted.entries()).toHaveLength(1));
				expect(mounted.entries()[0]).toMatchObject({
					entry: { kind: "progress", position: { unit: "pages", position: 134 } },
				});
				mounted.background.settle("submission-1", { status: "succeeded" });
				yield* eventually(() => expect(mounted.button("Update page").disabled).toBe(false));
				clickRyotElement(mounted.button("Update page"));
				const field = getByRole<HTMLInputElement>(mounted.view.container, "textbox");
				act(() => {
					fireEvent.change(field, { target: { value: "576" } });
				});
				act(() => {
					fireEvent.keyDown(field, { key: "Enter" });
				});
				yield* eventually(() => expect(mounted.entries()).toHaveLength(2));
				expect(mounted.entries()[1]).toMatchObject({
					entry: { kind: "complete", entityId: "book-1" },
				});
			} finally {
				mounted.view.unmount();
			}
		}),
	testTimeout,
);

it.live(
	"offers the backlog only for untracked titles, and opens the collection picker for its own title",
	() =>
		Effect.gen(function* () {
			const picked: unknown[] = [];
			const mounted = mount(bookMenu({ ...novel, state: "untracked" }), {
				adapter: {
					addToCollection: (input) =>
						Effect.sync(() => {
							picked.push(input);
							return { kind: "cancelled" as const };
						}),
				},
			});
			const items = () => {
				clickRyotElement(mounted.button("More actions for Pet Sematary"));
				return queryAllByRole(document.body, "menuitem").map((item) => item.textContent);
			};
			try {
				expect(items()).toEqual([
					"Log activity",
					String(testMediaCopy.text("log.submit.status", { status: "backlog" })),
					"Add to collection",
					"Rate or review",
				]);
				clickRyotElement(getByRole(document.body, "menuitem", { name: "Add to collection" }));
				yield* eventually(() => expect(picked).toEqual([{ entityId: "book-1" }]));
				yield* eventually(() => expect(queryByRole(document.body, "menu")).toBeNull());
				mounted.view.rerender(bookMenu(novel));
				expect(items()).toHaveLength(3);
			} finally {
				mounted.view.unmount();
			}
		}),
	testTimeout,
);
