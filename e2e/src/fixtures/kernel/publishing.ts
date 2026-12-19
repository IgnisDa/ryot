import type {
	PageDraft,
	PageSection,
	ShareTarget,
	VisitorAccess,
} from "@ryot-io/contract/modules/publishing/schemas";
import type { EntityId } from "@ryot-io/contract/schema/brands";
import { Effect, Schedule, Schema } from "effect";

import { requirePresent } from "~/support/assertions";

import type { Client } from "./auth";
import { getApiClient } from "./contract-client";

type ListSection = Extract<PageSection, { kind: "list" }>;

export const pageOf = (
	sections: readonly PageSection[],
	rest: Partial<PageDraft> = {},
): PageDraft => ({ sections, byline: false, accent: "default", title: "Shared page", ...rest });

export const collectionSection = (
	collection: EntityId,
	rest: Partial<ListSection> = {},
): ListSection => ({
	include: [],
	show: "list",
	kind: "list",
	id: collection,
	keepUpdated: false,
	source: { id: collection, kind: "collection" },
	...rest,
});

export const startPage = (client: Client, target: ShareTarget) =>
	client.call((api) => api.publishing.start({ payload: { target, kind: "target" } }));

export const previewPage = (client: Client, draft: PageDraft) =>
	client.call((api) => api.publishing.preview({ payload: { draft } }));

export const publishSaved = Effect.fn(function* (
	client: Client,
	payload: { readonly page: string; readonly digest: string; readonly revision: number },
) {
	yield* client
		.call((api) => api.publishing.publish({ payload }))
		.pipe(
			Effect.repeat({ schedule: Schedule.recurs(20), until: ({ state }) => state === "published" }),
		);
});

/** Saves a page and shows it to visitors as it is previewed now. */
export const publishDraft = Effect.fn(function* (
	client: Client,
	draft: PageDraft,
	page?: { readonly id: string; readonly revision: number },
) {
	const saved = yield* client.call((api) =>
		api.publishing.save({ payload: page ? { page, draft } : { draft } }),
	);
	const { digest, content } = yield* previewPage(client, draft);
	yield* publishSaved(client, { ...saved, digest });
	return { ...saved, content };
});

export const findSharedPage = Effect.fn(function* (client: Client, page: string) {
	const pages = yield* client.call((api) => api.publishing.pages());
	return requirePresent(
		pages.find((found) => found.page === page),
		"Missing shared page",
	);
});

export const readMainLink = Effect.fn(function* (client: Client, page: string) {
	const { links } = yield* findSharedPage(client, page);
	const link = requirePresent(
		links.find(({ label }) => label === null),
		"Missing link",
	).id;
	const { url } = yield* client.call((api) => api.publishing.link({ payload: { page, link } }));
	return { url, link };
});

const linkAccess = (page: string, url: string) => ({ page, token: new URL(url).hash.slice(1) });

export const openLink = (page: string, url: string, anonymous = getApiClient()) =>
	anonymous.call((api) => api.visitors.exchange({ payload: linkAccess(page, url) }));

export const readShared = (grant: typeof VisitorAccess.Type, anonymous = getApiClient()) =>
	anonymous.call((api) => api.visitors.read({ payload: grant }));

/** Everything an answer contains, to check what it leaves out. */
export const asText = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
