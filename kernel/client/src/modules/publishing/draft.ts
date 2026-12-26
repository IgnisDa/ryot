import type {
	OwnedPage,
	PageDraft,
	PageSection,
	SavedPage,
	SavePage,
} from "@ryot-io/contract/modules/publishing/schemas";
import type { useRyotSchedule } from "@ryot-io/plugin-client-sdk/react";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { Effect } from "effect";

import { sharingCode } from "./service";

/** A pause in typing this long saves what was written. */
const TYPING_PAUSE_MS = 800;

type Text = string | undefined;

const written = (key: "body" | "heading" | "introduction", value: Text) => {
	const text = value?.trim();
	return text ? { [key]: text } : {};
};

const tidySection = ({ body, heading, ...section }: PageSection): PageSection => ({
	...section,
	...written("body", body),
	...written("heading", heading),
});

/** The draft as it is stored, without the spaces left over from typing. */
const tidy = ({ title, sections, introduction, ...draft }: PageDraft): PageDraft => ({
	...draft,
	title: title.trim(),
	sections: sections.map(tidySection),
	...written("introduction", introduction),
});

/** Whether everything the owner wrote is saved, apart from spaces left over from typing. */
export const isSaved = ({ draft, saved }: Pick<DraftState, "draft" | "saved">) =>
	draft === saved || stableStringify(tidy(draft)) === stableStringify(tidy(saved));

/** Stands in a page's address until its first change is saved. */
export const NEW_PAGE = "new";

export const blankPage: PageDraft = { title: "", sections: [], byline: true, accent: "default" };

type DraftState = {
	readonly saving: boolean;
	/** Saved since the page was opened or last published. */
	readonly edited: boolean;
	/** What the owner sees, including words they are still typing. */
	readonly draft: PageDraft;
	readonly saved: PageDraft;
	readonly revision: number;
	/** What the preview shows and what is saved. */
	readonly settled: PageDraft;
	readonly error: null | Error;
	/** Missing until the first change of a new page is saved. */
	readonly page: string | undefined;
};

const opened = (
	page: string | undefined,
	{ draft, revision }: Pick<OwnedPage, "draft" | "revision">,
	edited: boolean,
): DraftState => ({
	page,
	draft,
	edited,
	revision,
	error: null,
	saved: draft,
	saving: false,
	settled: draft,
});

/** Saves a page while it is edited, one save at a time, so nothing typed is lost. */
export const createDraftSession = ({
	page,
	save,
	schedule,
}: {
	readonly schedule: Pick<ReturnType<typeof useRyotSchedule>, "run" | "after">;
	readonly page: { readonly id: string | undefined } & Pick<OwnedPage, "draft" | "revision">;
	readonly save: (input: typeof SavePage.Type) => Effect.Effect<typeof SavedPage.Type, Error>;
}) => {
	let state = opened(page.id, page, false);
	let cancelPause: undefined | (() => void);
	const listeners = new Set<() => void>();
	const update = (next: Partial<DraftState>) => {
		state = { ...state, ...next };
		for (const listener of listeners) {
			listener();
		}
	};
	const send = () => {
		const { saved, saving, settled, page: id, revision } = state;
		if (saving || saved === settled || sharingCode(state.error) === "stale") {
			return;
		}
		update({ saving: true });
		schedule.run(
			save({ draft: settled, ...(id === undefined ? {} : { page: { id, revision } }) }).pipe(
				Effect.match({
					onFailure: (error) => update({ error, saving: false }),
					onSuccess: (result) =>
						update({
							error: null,
							edited: true,
							saving: false,
							saved: settled,
							page: result.page,
							revision: result.revision,
						}),
				}),
			),
			() => {
				if (state.error === null) {
					send();
				}
			},
		);
	};
	const settle = () => {
		cancelPause?.();
		cancelPause = undefined;
		const settled = tidy(state.draft);
		if (stableStringify(settled) !== stableStringify(state.settled)) {
			update({ settled });
		}
		send();
	};
	return {
		/** Saves everything now, such as before leaving or publishing. */
		flush: settle,
		current: () => state,
		published: () => update({ edited: false }),
		subscribe: (listener: () => void) => {
			listeners.add(listener);
			return () => void listeners.delete(listener);
		},
		replace: (owned: Pick<OwnedPage, "draft" | "revision">) => {
			cancelPause?.();
			update(opened(state.page, owned, true));
		},
		edit: (draft: PageDraft, typing = false) => {
			cancelPause?.();
			update({ draft });
			if (typing) {
				cancelPause = schedule.after(TYPING_PAUSE_MS, settle);
			} else {
				settle();
			}
		},
	};
};
export type DraftSession = ReturnType<typeof createDraftSession>;

/** An identifier no other section of the page uses. */
export const newSectionId = (sections: readonly PageSection[]) => {
	const used = new Set(sections.map(({ id }) => id));
	let next = sections.length + 1;
	while (used.has(`section-${next}`)) {
		next += 1;
	}
	return `section-${next}`;
};

export const inserted = <Item>(items: readonly Item[], index: number, item: Item) => [
	...items.slice(0, index),
	item,
	...items.slice(index),
];

export const moved = <Item>(items: readonly Item[], from: number, to: number) => {
	const next = [...items];
	next.splice(to, 0, ...next.splice(from, 1));
	return next;
};
