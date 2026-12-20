import type { VisitorRows } from "@ryot-io/contract/modules/publishing/schemas";
import type { EntityId } from "@ryot-io/contract/schema/brands";
import { mediaReviewCreateContract } from "@ryot-io/media-plugin/contracts/operation-contracts";
import { Effect } from "effect";

import {
	createAuthenticatedClient,
	createCollection,
	createEntity,
	getApiClient,
	uploadPermanentAsset,
} from "~/fixtures/kernel";
import { waitForEventProjections } from "~/fixtures/kernel/events";
import { invokeOperation } from "~/fixtures/kernel/operations";
import {
	asText,
	collectionSection,
	findSharedPage,
	openLink,
	pageOf,
	previewPage,
	publishDraft,
	publishSaved,
	readMainLink,
	readShared,
	startPage,
} from "~/fixtures/kernel/publishing";
import {
	createBuiltinMediaLifecycleFixture,
	findMediaEntitySchema,
} from "~/fixtures/plugins/media";
import { assertPresent, requirePresent } from "~/support/assertions";
import { expect, it } from "~/support/effect-test";
import { nowIso } from "~/support/time";

type Client = Parameters<typeof uploadPermanentAsset>[0];

const uploadCover = (client: Client) =>
	uploadPermanentAsset(client, {
		contentType: "image/png",
		fileName: "private-cover.png",
		body: Buffer.from(
			"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
			"base64",
		),
	});

const addTo = (client: Client, collectionId: EntityId, entityId: EntityId) =>
	client.call((api) => api.collections.createMembership({ payload: { entityId, collectionId } }));

const readRows = (payload: VisitorRows) =>
	getApiClient().call((api) => api.visitors.rows({ payload }));

const namesOn = (grant: Parameters<typeof readShared>[0]) =>
	Effect.map(readShared(grant), ({ sections }) =>
		sections.flatMap(({ items }) => items.map(({ name }) => name)),
	);

const visit = (embed: boolean) =>
	getApiClient().call((api) =>
		api.visitors.publicPage({ payload: { embed, path: "/@test-gallery/picks" } }),
	);

it.live(
	"shares a long list in order, only as it was approved, and only to people with access",
	() =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const collection = yield* createCollection(client);
			const { schema } = yield* findMediaEntitySchema(client, "movie");
			const cover = yield* uploadCover(client);
			const movies = yield* Effect.forEach(
				Array.from({ length: 101 }, (_, index) => index),
				(index) =>
					createEntity(client, {
						name: `Entry ${index}`,
						entitySchema: schema.reference,
						properties: {
							publishYear: 1990,
							images: index === 100 ? [{ ...cover, purpose: "cover" }] : [],
						},
					}),
				{ concurrency: 8 },
			);
			for (const { id } of movies) {
				yield* addTo(client, collection.id, id);
			}
			const names = movies.map(({ name }) => name).toReversed();
			const draft = pageOf([collectionSection(collection.id, { include: ["photo"] })]);
			const saved = yield* client.call((api) => api.publishing.save({ payload: { draft } }));
			const seen = yield* previewPage(client, draft);
			expect(seen.sections[0]?.total).toBe(101);
			expect(seen.content.sections[0]?.items.map(({ name }) => name)).toEqual(names.slice(0, 24));

			const late = yield* createEntity(client, {
				properties: {},
				entitySchema: schema.reference,
				name: "Added after the preview",
			});
			yield* addTo(client, collection.id, late.id);
			const outdated = publishSaved(client, { ...saved, digest: seen.digest });
			expect(yield* Effect.flip(outdated)).toMatchObject({ code: "changed" });
			yield* client.call((api) =>
				api.collections.deleteMembership({
					payload: { entityId: late.id, collectionId: collection.id },
				}),
			);
			yield* outdated;

			const { page } = saved;
			const { url } = yield* readMainLink(client, page);
			const grant = yield* openLink(page, url);
			const read = Effect.map(readShared(grant), ({ sections }) =>
				requirePresent(sections[0], "Missing list"),
			);
			const first = yield* read;
			const shown = first.items.map(({ name }) => name);
			let after = first.next;
			while (after !== null) {
				const more = yield* readRows({ ...grant, after, section: first.id });
				shown.push(...more.items.map(({ name }) => name));
				after = more.next;
			}
			expect(shown).toEqual(names);
			expect(yield* asText(first)).not.toContain("1990");

			const [illustrated] = first.items;
			assertPresent(illustrated, "Missing item");
			expect(illustrated.image).toStartWith("data:image/jpeg;base64,");
			const item = readRows({ ...grant, item: illustrated.key });
			expect((yield* item).items).toEqual([illustrated]);

			yield* publishDraft(
				client,
				{ ...draft, introduction: "Second edition" },
				{ id: page, revision: saved.revision },
			);
			const again = yield* read;
			expect(again.items.map(({ key }) => key)).toEqual(first.items.map(({ key }) => key));
			const { link } = yield* readMainLink(client, page);
			const reset = yield* client.call((api) =>
				api.publishing.resetLink({ payload: { page, link } }),
			);
			expect(yield* Effect.isFailure(item)).toBe(true);
			expect(yield* Effect.isFailure(read)).toBe(true);
			expect(yield* Effect.isFailure(openLink(page, url))).toBe(true);
			expect((yield* readShared(yield* openLink(page, reset.url))).introduction).toBe(
				"Second edition",
			);
		}),
);

it.live("controls every way into a page separately and drops removed items straight away", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const collection = yield* createCollection(client);
		const { schema } = yield* findMediaEntitySchema(client, "movie");
		const ids = [];
		for (const name of ["Moon", "Arrival"]) {
			const { id } = yield* createEntity(client, {
				name,
				properties: {},
				entitySchema: schema.reference,
			});
			yield* addTo(client, collection.id, id);
			ids.push(id);
		}
		const [removed] = ids;
		assertPresent(removed, "Missing movie");
		const { page } = yield* publishDraft(
			client,
			pageOf([
				{ id: "note", kind: "text", body: "Updated every week" },
				collectionSection(collection.id, { keepUpdated: true }),
			]),
		);
		const main = yield* readMainLink(client, page);
		const extra = yield* client.call((api) =>
			api.publishing.addLink({ payload: { page, label: "Class" } }),
		);
		const expired = client.call((api) =>
			api.publishing.addLink({
				payload: { page, label: "Expired", expiresAt: "2000-01-01T00:00:00.000Z" },
			}),
		);
		expect(yield* Effect.flip(expired)).toMatchObject({ code: "expiry" });
		const labeled = (yield* findSharedPage(client, page)).links.find(
			({ label }) => label === "Class",
		);
		assertPresent(labeled, "Missing link");
		const primary = yield* openLink(page, main.url);
		const secondary = yield* openLink(page, extra.url);
		expect(yield* namesOn(secondary)).toEqual(["Arrival", "Moon"]);
		yield* client.call((api) => api.publishing.removeLink({ payload: { page, link: labeled.id } }));
		expect(yield* Effect.isFailure(namesOn(secondary))).toBe(true);
		expect(yield* Effect.isFailure(openLink(page, extra.url))).toBe(true);

		const address = { embed: false, path: "picks", indexed: false, handle: "test-gallery" };
		const makePublic = (embed: boolean) =>
			client.call((api) =>
				api.publishing.audience({
					payload: { page, audience: "public", address: { ...address, embed } },
				}),
			);
		yield* makePublic(false);
		const visitor = yield* visit(false);
		expect(yield* Effect.isFailure(visit(true))).toBe(true);
		yield* makePublic(true);
		expect(yield* namesOn(yield* visit(true))).toEqual(["Arrival", "Moon"]);
		yield* client.call((api) => api.publishing.audience({ payload: { page, audience: "link" } }));
		expect(yield* Effect.isFailure(visit(false))).toBe(true);
		expect(yield* Effect.isFailure(namesOn(visitor))).toBe(true);
		expect(yield* namesOn(primary)).toEqual(["Arrival", "Moon"]);

		yield* client.call((api) =>
			api.collections.deleteMembership({
				payload: { entityId: removed, collectionId: collection.id },
			}),
		);
		expect(yield* namesOn(primary)).toEqual(["Arrival"]);
	}),
);

it.live("shows a rating and a review only after the owner includes each of them", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const { schema } = yield* findMediaEntitySchema(client, "movie");
		const cover = yield* uploadCover(client);
		const movie = yield* createEntity(client, {
			name: "Night train",
			entitySchema: schema.reference,
			properties: { publishYear: 1959, images: [{ ...cover, purpose: "cover" }] },
		});
		yield* invokeOperation(
			client,
			mediaReviewCreateContract,
			{ rating: 82, isSpoiler: false, entityId: movie.id, text: "The last shot stayed with me." },
			{ idempotencyKey: "new-review" },
		);
		const start = yield* startPage(client, { kind: "item", entityId: movie.id });
		const { content, sections } = yield* previewPage(client, start);
		const offered = requirePresent(sections[0], "Missing section").fields;
		const idOf = (key: string) =>
			requirePresent(
				offered.find(({ id }) => id.endsWith(`/${key}`)),
				`Missing ${key}`,
			).id;
		const [year, rating, review] = [idOf("publishYear"), idOf("userRating"), idOf("review")];
		expect(content.title).toBe("Night train");
		expect(content.sections[0]?.items).toMatchObject([
			{ image: null, name: "Night train", values: { [year]: 1959 } },
		]);
		expect(
			offered.filter(({ about }) => about === "owner").every(({ included }) => !included),
		).toBe(true);
		const including = Effect.fn(function* (include: readonly string[]) {
			const draft = pageOf([
				{ include, id: "movie", kind: "item", keepUpdated: false, entityId: movie.id },
			]);
			const { page } = yield* publishDraft(client, draft);
			const { url } = yield* readMainLink(client, page);
			const [section] = (yield* readShared(yield* openLink(page, url))).sections;
			return requirePresent(section?.items[0], "Missing movie");
		});
		expect((yield* including([rating])).values).toEqual({ [rating]: 82 });
		expect((yield* including([review])).values).toEqual({
			[review]: "The last shot stayed with me.",
		});
		const complete = yield* including([year, rating, review, "photo"]);
		expect(complete.image).toStartWith("data:image/jpeg;base64,");
		expect(complete.values).toEqual({
			[year]: 1959,
			[rating]: 82,
			[review]: "The last shot stayed with me.",
		});
	}),
);

it.live("starts a page only from what the library holds, and copies it without its links", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const suggested = Effect.map(
			client.call((api) => api.publishing.sources()),
			({ startingPoints }) => startingPoints.map(({ reference }) => reference),
		);
		expect((yield* suggested).map(({ kind }) => kind)).not.toContain("plugin");
		const { entityId, completeEventSchemaSlug } = yield* createBuiltinMediaLifecycleFixture(client);
		yield* client.call((api) =>
			api.events.create({
				payload: [
					{
						entityId,
						properties: {},
						occurredAt: nowIso(),
						eventSchemaSlug: completeEventSchemaSlug,
					},
				],
			}),
		);
		yield* waitForEventProjections(client);
		const reference = requirePresent(
			(yield* suggested).find(({ kind }) => kind === "plugin"),
			"Missing starting point",
		);
		const draft = yield* client.call((api) =>
			api.publishing.start({ payload: { reference, kind: "starting-point" } }),
		);
		expect(draft.sections.map(({ kind }) => kind)).toEqual(["numbers", "numbers", "list"]);

		const { page } = yield* publishDraft(client, draft);
		const copy = yield* client.call((api) => api.publishing.duplicate({ payload: { page } }));
		expect(yield* findSharedPage(client, copy.page)).toMatchObject({
			links: [],
			draft: true,
			audience: "private",
		});
		const copied = yield* client.call((api) =>
			api.publishing.page({ params: { page: copy.page } }),
		);
		expect(copied.draft).toEqual(draft);
	}),
);

it.live("offers Shared pages in the sidebar once, and not after it was removed", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const arrangement = client.call((api) => api.applications.arrangement());
		const sharedPages = Effect.map(arrangement, ({ active, catalog }) =>
			catalog.filter(({ key, kind }) => kind === "shared-pages" && active.includes(key)),
		);
		const text = pageOf([{ id: "note", kind: "text", body: "Hello" }]);
		expect(yield* sharedPages).toEqual([]);
		yield* publishDraft(client, text);
		const [offered] = yield* sharedPages;
		assertPresent(offered, "Shared pages were not offered");
		const { active, revision } = yield* arrangement;
		yield* client.call((api) =>
			api.applications.replaceSelection({
				payload: {
					submittedAt: nowIso(),
					expectedRevision: revision,
					idempotencyKey: "remove-shared-pages",
					selection: active.filter((key) => key !== offered.key),
				},
			}),
		);
		yield* publishDraft(client, text);
		expect(yield* sharedPages).toEqual([]);
	}),
);
