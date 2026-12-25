import { expect } from "bun:test";

import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";
import { useState } from "react";

import { makeAuthenticatedApiStub } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";
import { PageTitleProvider } from "#/modules/navigation/page-title";
import { EdgeContext, ShellChromeContext } from "#/modules/shell/authenticated-shell-context";

import { blankPage } from "./draft";
import { type EditorSearch, PageEditor } from "./editor";
import { createTestPublishing, listDraft } from "./publishing.test-support";
import { pageQuery, pagesQuery, previewQuery } from "./service";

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

function NewEditor() {
	const [id, setId] = useState<string>();
	const [search, setSearch] = useState<EditorSearch>({});
	const pages = useRyotQuery(pagesQuery);
	return pages.data ? (
		<PageEditor
			onCreated={setId}
			pages={pages.data.pages}
			origin={pages.data.origin}
			page={{ revision: 0, id: undefined, draft: blankPage }}
			summary={pages.data.pages.find(({ page }) => page === id)}
			panels={{ ...search, open: setSearch, swap: setSearch, close: () => setSearch({}) }}
		/>
	) : null;
}

function Editor() {
	const [search, setSearch] = useState<EditorSearch>({});
	const page = useRyotQuery(pageQuery, "page", { refreshOnMutation: false });
	const pages = useRyotQuery(pagesQuery);
	const summary = pages.data?.pages.at(0);
	return page.data && pages.data && summary ? (
		<PageEditor
			summary={summary}
			pages={pages.data.pages}
			origin={pages.data.origin}
			page={{ ...page.data, id: "page" }}
			panels={{ ...search, open: setSearch, swap: setSearch, close: () => setSearch({}) }}
		/>
	) : null;
}

const edge = { compact: false, intent: "none", owner: "kernel" } as const;

const mount = (
	content = <Editor />,
	publishing = createTestPublishing({ page: { draft, published: draft } }),
) => {
	const { advance } = mountHostedTestScreen(
		<EdgeContext.Provider value={edge}>
			<ShellChromeContext.Provider value={chrome}>
				<PageTitleProvider>{content}</PageTitleProvider>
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
	"opens the current draft after a conflict and saves against its revision",
	() =>
		Effect.gen(function* () {
			const { calls, pages, pause } = mount();
			const title = yield* Effect.promise(() => screen.findByRole("textbox", { name: "Title" }));
			const stored = pages.get("page");
			assert(stored);

			stored.revision = 1;
			stored.draft = { ...draft, title: "Spring books" };
			fireEvent.change(title, { target: { value: "Local edit" } });
			yield* pause;

			const openNewer = yield* Effect.promise(() =>
				screen.findByRole("button", { name: "Open the newer version" }),
			);
			expect(stored.draft.title).toBe("Spring books");

			stored.revision = 2;
			stored.draft = { ...stored.draft, title: "Summer books" };
			fireEvent.click(openNewer);
			yield* Effect.promise(() => screen.findByDisplayValue("Summer books"));
			expect(screen.queryByRole("button", { name: "Open the newer version" })).toBeNull();

			fireEvent.change(title, { target: { value: "Summer reading" } });
			yield* pause;
			yield* Effect.promise(() =>
				waitFor(() => {
					expect(stored.draft.title).toBe("Summer reading");
					expect(stored.revision).toBe(3);
				}),
			);
			expect(calls).toEqual(["save Local edit", "save Summer reading"]);
		}),
	testTimeout,
);

it.live(
	"stores a new page only once it is written, and asks who can see it before publishing",
	() =>
		Effect.gen(function* () {
			const { calls, pages, pause } = mount(<NewEditor />, createTestPublishing());
			const title = yield* Effect.promise(() => screen.findByRole("textbox", { name: "Title" }));
			yield* pause;
			expect(calls).toEqual([]);
			expect(screen.queryByText("Saved")).toBeNull();
			expect(screen.getByRole<HTMLButtonElement>("button", { name: "Share" }).disabled).toBe(true);

			fireEvent.change(title, { target: { value: "Summer books" } });
			yield* pause;
			yield* Effect.promise(() => waitFor(() => expect(calls).toEqual(["save Summer books"])));
			fireEvent.change(title, { target: { value: "Summer reading" } });
			yield* pause;
			yield* Effect.promise(() =>
				waitFor(() => expect(calls).toEqual(["save Summer books", "save Summer reading"])),
			);
			expect(pages.size).toBe(1);
			yield* Effect.promise(() => screen.findByText("Saved"));

			fireEvent.click(screen.getByRole("button", { name: "Share" }));
			const dialog = yield* Effect.promise(() =>
				screen.findByRole("dialog", { name: "Share Summer reading" }),
			);
			expect(
				within(dialog)
					.getByRole("radio", { name: "Anyone with the link" })
					.getAttribute("aria-checked"),
			).toBe("true");
			expect(pages.get("page-1")?.published).toBeNull();

			fireEvent.click(within(dialog).getByRole("button", { name: "Publish" }));
			yield* Effect.promise(() =>
				waitFor(() => expect(pages.get("page-1")?.published?.title).toBe("Summer reading")),
			);
			yield* Effect.promise(() =>
				screen.findByDisplayValue("https://example.test/s/page-1#secret"),
			);
		}),
	testTimeout,
);

function DraftPreview() {
	useRyotQuery(previewQuery, draft);
	return null;
}
function PreviewScreen() {
	const [open, setOpen] = useState(true);
	return (
		<>
			<button type="button" onClick={() => setOpen(false)}>
				Close preview
			</button>
			{open ? <DraftPreview /> : null}
		</>
	);
}

it.live(
	"cancels a pending preview when its last consumer closes",
	() =>
		Effect.gen(function* () {
			let previewState = "idle";
			const layer = makeAuthenticatedApiStub({
				publishing: {
					preview: () =>
						Effect.sync(() => {
							previewState = "started";
						}).pipe(
							Effect.andThen(Effect.never),
							Effect.onInterrupt(() =>
								Effect.sync(() => {
									previewState = "interrupted";
								}),
							),
						),
				},
			});
			mountHostedTestScreen(<PreviewScreen />, { layer, query: () => Effect.die("unused") });
			yield* Effect.promise(() => waitFor(() => expect(previewState).toBe("started")));
			fireEvent.click(screen.getByRole("button", { name: "Close preview" }));
			yield* Effect.promise(() => waitFor(() => expect(previewState).toBe("interrupted")));
		}),
	testTimeout,
);
