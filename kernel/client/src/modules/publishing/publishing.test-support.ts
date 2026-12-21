import {
	type OwnedPage,
	type PageDraft,
	type SectionPreview,
	type SharedPageSummary,
	type ShareSources,
	shareSubject,
	SharingError,
} from "@ryot-io/contract/modules/publishing/schemas";
import { EntityId } from "@ryot-io/contract/schema/brands";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Effect } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";
import { makeAuthenticatedApiStub } from "#/api/ports.test-layer";

export const collection = { kind: "collection", id: EntityId.make("books") } as const;

export const listDraft: PageDraft = {
	byline: true,
	accent: "default",
	title: "Winter books",
	sections: [
		{
			id: "list",
			kind: "list",
			show: "list",
			include: ["year"],
			keepUpdated: false,
			source: collection,
		},
	],
};

const fields: SectionPreview["fields"] = [
	{ id: "year", filled: true, label: "Year", about: "item", included: true },
	{ id: "rating", filled: true, about: "owner", included: false, label: "Your rating" },
	{ id: "empty", about: "item", filled: false, label: "Empty", included: false },
];
const sources: ShareSources = {
	items: [],
	numbers: [],
	startingPoints: [],
	lists: [{ icon: null, source: collection, name: "Winter books" }],
};

const stale = () =>
	new AuthenticatedApiError({
		cause: new SharingError({ code: "stale", reason: kernelMessage("error.publishing.stale") }),
	});

type Stored = { draft: PageDraft; revision: number; published: null | PageDraft };

/** An account's shared pages kept in memory, with what was asked of it in `calls`. */
export const createTestPublishing = (
	initial: Readonly<Record<string, Omit<Stored, "revision">>> = {},
) => {
	const calls: string[] = [];
	const pages = new Map<string, Stored>(
		Object.entries(initial).map(([id, page]) => [id, { ...page, revision: 0 }]),
	);
	const get = (id: string) => {
		const page = pages.get(id);
		return page ? Effect.succeed(page) : Effect.die(`No page ${id}`);
	};
	const summary = (id: string, { draft, published }: Stored): SharedPageSummary => {
		const first = draft.sections.at(0);
		return {
			page: id,
			items: [],
			cover: null,
			address: null,
			openedAt: null,
			attention: false,
			title: draft.title,
			accent: draft.accent,
			draft: published === null,
			subject: first ? shareSubject(first) : null,
			audience: published === null ? "private" : "link",
			changed: published !== null && JSON.stringify(published) !== JSON.stringify(draft),
			links:
				published === null ? [] : [{ id: "own", label: null, openedAt: null, expiresAt: null }],
		};
	};
	const layer = makeAuthenticatedApiStub({
		publishing: {
			sources: () => Effect.succeed(sources),
			start: () => Effect.succeed(listDraft),
			pages: () => Effect.sync(() => [...pages].map(([id, page]) => summary(id, page))),
			link: (_scope, { payload: { page } }) =>
				Effect.succeed({ url: `https://example.test/s/${page}#secret` }),
			page: (_scope, { params: { page: id } }) =>
				Effect.map(get(id), (page): OwnedPage => ({
					draft: page.draft,
					revision: page.revision,
					summary: summary(id, page),
				})),
			publish: (_scope, { payload: { page } }) =>
				Effect.map(get(page), (stored) => {
					calls.push(`publish ${stored.draft.title}`);
					stored.published = stored.draft;
					return { state: "published" as const };
				}),
			save: (_scope, { payload: { page, draft } }) =>
				Effect.gen(function* () {
					calls.push(`save ${draft.title}`);
					if (!page) {
						const id = `page-${pages.size + 1}`;
						pages.set(id, { draft, revision: 0, published: null });
						return { page: id, revision: 0 };
					}
					const stored = yield* get(page.id);
					if (stored.revision !== page.revision) {
						return yield* stale();
					}
					stored.draft = draft;
					stored.revision += 1;
					return { page: page.id, revision: stored.revision };
				}),
			preview: (_scope, { payload: { draft } }) =>
				Effect.succeed({
					requiresPro: draft.sections.length > 1,
					digest: JSON.stringify(draft).slice(0, 100),
					sections: draft.sections.map((section): SectionPreview => ({
						total: 1,
						sorts: [],
						filters: [],
						excluded: 0,
						arguments: [],
						id: section.id,
						state: "ready",
						truncated: false,
						fields: section.kind === "list" ? fields : [],
						name: section.kind === "list" ? "Winter books" : null,
					})),
					content: {
						cover: null,
						title: draft.title,
						accent: draft.accent,
						byline: draft.byline ? "Maya" : null,
						sections: draft.sections.map((section) => ({
							next: null,
							id: section.id,
							...(section.body ? { body: section.body } : {}),
							...(section.heading ? { heading: section.heading } : {}),
							kind: section.kind === "list" ? ("list" as const) : ("text" as const),
							items:
								section.kind === "list"
									? [
											{
												key: "1",
												image: null,
												name: "Piranesi",
												values: { rating: 90, year: 2020 },
											},
										]
									: [],
							columns:
								section.kind === "list"
									? fields
											.filter(({ id }) => section.include.includes(id))
											.map(({ id, label }) => ({
												id,
												type: "number" as const,
												label: typeof label === "string" ? label : id,
											}))
									: [],
						})),
					},
				}),
		},
	});
	return { calls, layer, pages };
};
