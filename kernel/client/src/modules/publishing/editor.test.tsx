import { expect } from "bun:test";

import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";
import { useState } from "react";

import { mountHostedTestScreen } from "#/host-screen.test-support";
import { PageTitleProvider } from "#/modules/navigation/page-title";
import { EdgeContext, ShellChromeContext } from "#/modules/shell/authenticated-shell-context";

import { type EditorSearch, PageEditor } from "./editor";
import { createTestPublishing, listDraft } from "./publishing.test-support";
import { pageQuery, pagesQuery } from "./service";

const draft = {
	...listDraft,
	sections: [
		...listDraft.sections,
		{ id: "words", kind: "text" as const, heading: "Where to start", body: "Start with Piranesi" },
	],
};

const chrome = {
	safeAreaTop: 0,
	safeAreaBottom: 0,
	drawerId: "drawer",
	isDrawerOpen: false,
	onBack: () => undefined,
	triggerRef: { current: null },
	onOpenDrawer: () => undefined,
	onKernelShortcut: () => undefined,
};

function Editor() {
	const [search, setSearch] = useState<EditorSearch>({});
	const page = useRyotQuery(pageQuery, "page", { refreshOnMutation: false });
	const pages = useRyotQuery(pagesQuery);
	const summary = pages.data?.pages.at(0);
	return page.data && pages.data && summary ? (
		<PageEditor
			page={page.data}
			summary={summary}
			pages={pages.data.pages}
			origin={pages.data.origin}
			panels={{ ...search, open: setSearch, swap: setSearch, close: () => setSearch({}) }}
		/>
	) : null;
}

const edge = { compact: false, intent: "none", owner: "kernel" } as const;

const mount = (published = draft) => {
	const publishing = createTestPublishing({ page: { draft, published } });
	const { advance } = mountHostedTestScreen(
		<EdgeContext.Provider value={edge}>
			<ShellChromeContext.Provider value={chrome}>
				<PageTitleProvider>
					<Editor />
				</PageTitleProvider>
			</ShellChromeContext.Provider>
		</EdgeContext.Provider>,
		{ layer: publishing.layer, query: () => Effect.die("unused") },
	);
	/** Typing is saved after a short pause. */
	return { ...publishing, pause: Effect.promise(() => advance(1000)) };
};
const headings = () =>
	screen.getAllByRole("heading", { level: 2 }).map(({ textContent }) => textContent);

it.live(
	"keeps edits from visitors until they are published",
	() =>
		Effect.gen(function* () {
			const { pages, calls, pause } = mount();
			const title = yield* Effect.promise(() => screen.findByRole("textbox", { name: "Title" }));
			const publish = screen.getByRole<HTMLButtonElement>("button", { name: "Publish changes" });
			expect(publish.disabled).toBe(true);
			fireEvent.change(title, { target: { value: "Spring books" } });
			yield* pause;
			yield* Effect.promise(() =>
				waitFor(() => expect(pages.get("page")?.draft.title).toBe("Spring books")),
			);
			yield* Effect.promise(() => screen.findByText("Saved"));
			expect(screen.getByText("Unpublished changes")).toBeTruthy();
			expect(pages.get("page")?.published?.title).toBe("Winter books");
			fireEvent.click(publish);
			yield* Effect.promise(() =>
				waitFor(() => expect(screen.queryByText("Unpublished changes")).toBeNull()),
			);
			expect(calls).toEqual(["save Spring books", "publish Spring books"]);
			expect(pages.get("page")?.published?.title).toBe("Spring books");
		}),
	testTimeout,
);

it.live(
	"moves and removes sections, and brings a removed one back where it was",
	() =>
		Effect.gen(function* () {
			const { pages } = mount();
			const ids = () => pages.get("page")?.draft.sections.map(({ id }) => id);
			const [down] = yield* Effect.promise(() => screen.findAllByRole("button", { name: /down/i }));
			fireEvent.click(down);
			yield* Effect.promise(() => waitFor(() => expect(ids()).toEqual(["words", "list"])));
			const [actions] = screen.getAllByRole("button", { name: /actions|more/i });
			fireEvent.click(actions);
			fireEvent.click(
				yield* Effect.promise(() => screen.findByRole("menuitem", { name: "Delete" })),
			);
			yield* Effect.promise(() => waitFor(() => expect(ids()).toEqual(["list"])));
			fireEvent.click(screen.getByRole("button", { name: "Undo" }));
			yield* Effect.promise(() => waitFor(() => expect(ids()).toEqual(["words", "list"])));
			expect(headings().length).toBeGreaterThan(0);
			expect(within(document.body).getByText("Start with Piranesi")).toBeTruthy();
		}),
	testTimeout,
);

it.live(
	"adds a text section from the picker and opens its settings",
	() =>
		Effect.gen(function* () {
			const { pages, pause } = mount();
			fireEvent.click(
				yield* Effect.promise(() => screen.findByRole("button", { name: "Add section" })),
			);
			fireEvent.click(yield* Effect.promise(() => screen.findByRole("button", { name: "Text" })));
			const heading = yield* Effect.promise(() =>
				screen.findByRole("textbox", { name: /Heading/ }),
			);
			fireEvent.change(heading, { target: { value: "After that" } });
			yield* pause;
			yield* Effect.promise(() =>
				waitFor(() =>
					expect(pages.get("page")?.draft.sections.at(-1)).toMatchObject({
						kind: "text",
						heading: "After that",
					}),
				),
			);
		}),
	testTimeout,
);
