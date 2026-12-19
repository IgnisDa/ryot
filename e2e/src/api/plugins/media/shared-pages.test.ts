import {
	mediaCopyWriteRecipe,
	mediaReviewCreateRecipe,
} from "@ryot-io/media-plugin/contracts/operation-recipes";
import { Effect } from "effect";

import {
	createAuthenticatedClient,
	createCollection,
	createEntity,
	getApiClient,
	uploadPermanentAsset,
} from "~/fixtures/kernel";
import { invokeOperation } from "~/fixtures/kernel/operations";
import { findMediaEntitySchema } from "~/fixtures/plugins/media";
import { assertPresent } from "~/support/assertions";
import { expect, it } from "~/support/effect-test";

const coverFor = (client: Parameters<typeof uploadPermanentAsset>[0]) =>
	uploadPermanentAsset(client, {
		contentType: "image/png",
		fileName: "private-cover.png",
		body: Buffer.from(
			"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
			"base64",
		),
	});
it.live(
	"captures all ordered members, rejects stale approval and restricts images to the published edition",
	() =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const collection = yield* createCollection(client);
			const { schema } = yield* findMediaEntitySchema(client, "movie");
			const cover = yield* coverFor(client);
			const include = (entityId: typeof collection.id) =>
				client.call((api) =>
					api.collections.createMembership({ payload: { entityId, collectionId: collection.id } }),
				);
			const names = [];
			for (let index = 0; index < 101; index++) {
				const name = `Entry ${index}`;
				const entity = yield* createEntity(client, {
					name,
					entitySchema: schema.reference,
					properties: {
						publishYear: 1990,
						images: index === 100 ? [{ ...cover, purpose: "cover" }] : [],
					},
				});
				yield* include(entity.id);
				names.unshift(name);
			}
			const prepare = client.call((api) =>
				api.publishing.prepare({
					payload: {
						images: true,
						details: true,
						source: { id: collection.id, kind: "collection" },
					},
				}),
			);
			const preview = yield* prepare;
			expect(preview.content.items.map((item) => item.name)).toEqual(names);
			expect(preview.content.items[0]?.image).toStartWith("data:image/jpeg;base64,");
			const skipped = yield* createCollection(client);
			yield* include(skipped.id);
			const publish = (preparation: string) =>
				client.call((api) => api.publishing.publish({ payload: { preparation } }));
			expect(yield* Effect.isFailure(publish(preview.preparation))).toBe(true);
			const approved = yield* prepare;
			expect(approved.excluded).toBe(1);
			const { url } = yield* publish(approved.preparation);
			const [summary] = yield* client.call((api) => api.publishing.pages());
			assertPresent(summary, "Page missing");
			const anonymous = getApiClient();
			const grant = yield* anonymous.call((api) =>
				api.visitors.exchange({
					payload: { page: summary.page, token: new URL(url).hash.slice(1) },
				}),
			);
			const first = yield* anonymous.call((api) => api.visitors.read({ payload: grant }));
			expect(first.items).toEqual(approved.content.items.slice(0, 24));
			expect(first.nextSection).toBe(0);
			const after = first.nextCursor;
			assertPresent(after, "Missing continuation");
			const more = anonymous.call((api) => api.visitors.read({ payload: { ...grant, after } }));
			expect((yield* more).items).toEqual(approved.content.items.slice(24, 48));
			const key = first.items[0]?.key;
			assertPresent(key, "Missing image key");
			const image = anonymous.call((api) =>
				api.visitors.read({ payload: { ...grant, item: key } }),
			);
			expect((yield* image).items).toEqual(approved.content.items.slice(0, 1));
			const replacement = yield* prepare;
			yield* publish(replacement.preparation);
			expect((yield* image).items[0]?.key).toBe(key);
			expect(yield* Effect.isFailure(more)).toBe(true);
			yield* client.call((api) =>
				api.publishing.withdraw({ payload: { item: key, action: "remove", page: summary.page } }),
			);
			expect(yield* Effect.isFailure(image)).toBe(true);
			const reduced = yield* client.call((api) =>
				api.publishing.review({ payload: { page: summary.page } }),
			);
			expect(reduced.content.items).toHaveLength(100);
			expect(reduced.readOnly).toBe(true);
			yield* client.call((api) =>
				api.publishing.withdraw({ payload: { action: "revoke", page: summary.page } }),
			);
			expect(yield* Effect.isFailure(more)).toBe(true);
			expect(yield* Effect.isFailure(image)).toBe(true);
		}),
);

it.live(
	"checks each audience independently and drops removed automatic members before a refresh",
	() =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const collection = yield* createCollection(client);
			const { schema } = yield* findMediaEntitySchema(client, "movie");
			const entity = yield* createEntity(client, {
				name: "Published",
				entitySchema: schema.reference,
				properties: { publishYear: 2001 },
			});
			const membership = { entityId: entity.id, collectionId: collection.id };
			yield* client.call((api) => api.collections.createMembership({ payload: membership }));
			const other = yield* createCollection(client);
			const otherSource = { id: other.id, kind: "collection" as const };
			const second = { entityId: entity.id, collectionId: other.id };
			yield* client.call((api) => api.collections.createMembership({ payload: second }));
			const source = { id: collection.id, kind: "collection" as const };
			const prepared = yield* client.call((api) =>
				api.publishing.prepare({
					payload: {
						source,
						images: false,
						details: false,
						sections: [
							{
								images: false,
								details: false,
								automatic: true,
								source: otherSource,
								heading: "Another list",
							},
							{ source, images: false, details: false, automatic: true, heading: "Updated picks" },
						],
					},
				}),
			);
			const original = yield* client.call((api) =>
				api.publishing.publish({ payload: { preparation: prepared.preparation } }),
			);
			const [summary] = yield* client.call((api) => api.publishing.pages());
			assertPresent(summary, "Missing page");
			const page = summary.page;
			const extra = yield* client.call((api) =>
				api.publishing.addLink({ payload: { page, label: "Class" } }),
			);
			const expired = client.call((api) =>
				api.publishing.addLink({
					payload: { page, label: "Expired", expiresAt: "2000-01-01T00:00:00.000Z" },
				}),
			);
			expect(yield* Effect.isFailure(expired)).toBe(true);
			const [updated] = yield* client.call((api) => api.publishing.pages());
			const link = updated?.links[0]?.id;
			assertPresent(link, "Missing link");
			const anon = getApiClient();
			const open = (url: string) =>
				anon.call((api) =>
					api.visitors.exchange({ payload: { page, token: new URL(url).hash.slice(1) } }),
				);
			const read = (grant: { page: string; token: string }) =>
				anon.call((api) => api.visitors.read({ payload: grant }));
			const primary = yield* open(original.url);
			const secondary = yield* open(extra.url);
			expect((yield* read(secondary)).items).toEqual(prepared.content.items);
			yield* client.call((api) =>
				api.publishing.withdraw({ payload: { page, link, action: "revoke" } }),
			);
			expect(yield* Effect.isFailure(read(secondary))).toBe(true);
			expect(yield* Effect.isFailure(open(extra.url))).toBe(true);
			const address = { embed: false, path: "picks", indexed: false, handle: "test-gallery" };
			const publicPage = (embed: boolean) =>
				anon.call((api) =>
					api.visitors.publicPage({ payload: { embed, path: "/@test-gallery/picks" } }),
				);
			yield* client.call((api) => api.publishing.address({ payload: { page, address } }));
			const publicGrant = yield* publicPage(false);
			expect(yield* Effect.isFailure(publicPage(true))).toBe(true);
			yield* client.call((api) =>
				api.publishing.address({ payload: { page, address: { ...address, embed: true } } }),
			);
			const framed = yield* publicPage(true);
			expect((yield* read(framed)).items).toEqual(prepared.content.items);
			yield* client.call((api) => api.publishing.address({ payload: { page, address: null } }));
			expect(yield* Effect.isFailure(read(framed))).toBe(true);
			expect(yield* Effect.isFailure(read(publicGrant))).toBe(true);
			expect((yield* read(primary)).items).toEqual(prepared.content.items);
			yield* client.call((api) => api.collections.deleteMembership({ payload: membership }));
			yield* client.call((api) => api.collections.deleteMembership({ payload: second }));
			expect((yield* read(primary)).items).toEqual(
				prepared.content.items.filter((item) => item.section === 0),
			);
			expect(
				(yield* client.call((api) => api.publishing.review({ payload: { page } }))).content.items,
			).toEqual((yield* read(primary)).items);
			const added = yield* createEntity(client, {
				properties: {},
				name: "New addition",
				entitySchema: schema.reference,
			});
			yield* client.call((api) =>
				api.collections.createMembership({
					payload: { entityId: added.id, collectionId: collection.id },
				}),
			);
			const refresh = client.call((api) => api.publishing.updateNow({ payload: { page } }));
			yield* refresh;
			expect((yield* read(primary)).items.map((item) => item.name)).toEqual([
				"Published",
				"New addition",
			]);
			expect((yield* client.call((api) => api.publishing.pages()))[0]?.paused).toBe(true);
			yield* client.call((api) => api.collections.createMembership({ payload: second }));
			yield* refresh;
			const latest = yield* read(primary);
			expect(latest.items.map((item) => item.name)).toEqual([
				"Published",
				"Published",
				"New addition",
			]);
			expect((yield* client.call((api) => api.publishing.pages()))[0]?.paused).toBe(false);
			const addedKey = latest.items[2]?.key;
			assertPresent(addedKey, "Missing automatic member");
			yield* client.call((api) =>
				api.publishing.withdraw({ payload: { page, item: addedKey, action: "remove" } }),
			);
			expect(yield* Effect.isFailure(refresh)).toBe(true);
			expect((yield* read(primary)).items).toHaveLength(2);
		}),
);

it.live("publishes each owned title once without inventory details or unowned titles", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const { schema } = yield* findMediaEntitySchema(client, "movie");
		const cover = yield* coverFor(client);
		const movie = yield* createEntity(client, {
			name: "Moon",
			entitySchema: schema.reference,
			properties: { publishYear: 2009, images: [{ ...cover, purpose: "cover" }] },
		});
		yield* createEntity(client, {
			properties: {},
			name: "Arrival",
			entitySchema: schema.reference,
		});
		for (const copyId of ["disc", "download"]) {
			yield* invokeOperation(
				client,
				mediaCopyWriteRecipe,
				{
					copyId,
					action: "add",
					entityId: movie.id,
					details: { format: "digital", resolution: "1080" },
				},
				{ idempotencyKey: copyId },
			);
		}
		const options = yield* client.call((api) => api.publishing.dataset());
		const selection = options.find((option) => option.dataset.query === "owned-movies");
		assertPresent(selection, "Missing selection");
		const prepare = (include: boolean) =>
			client.call((api) =>
				api.publishing.prepare({
					payload: {
						images: false,
						details: false,
						title: "My collection",
						source: { kind: "page", id: movie.id },
						sections: [
							{ images: include, details: include, heading: "Movies", dataset: selection.dataset },
						],
					},
				}),
			);
		const illustrated = yield* prepare(true);
		expect(illustrated.content.items[0]?.detail).toBe("2009");
		expect(illustrated.content.items[0]?.image).toStartWith("data:image/jpeg;base64,");
		const preview = yield* prepare(false);
		const [item] = preview.content.items;
		assertPresent(item, "Missing movie");
		expect(preview.content.items).toEqual([
			{ section: 1, image: null, name: "Moon", detail: null, key: item.key, format: "gallery" },
		]);
	}),
);

it.live("shares a single review only after choosing individual fields", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const { schema } = yield* findMediaEntitySchema(client, "movie");
		const cover = yield* coverFor(client);
		const movie = yield* createEntity(client, {
			name: "Night train",
			entitySchema: schema.reference,
			properties: { images: [{ ...cover, purpose: "cover" }] },
		});
		yield* invokeOperation(
			client,
			mediaReviewCreateRecipe,
			{ rating: 82, isSpoiler: false, entityId: movie.id, text: "The last shot stayed with me." },
			{ idempotencyKey: "new-review" },
		);
		const options = yield* client.call((api) => api.publishing.dataset());
		const option = options.find((item) => item.dataset.query === "share-review");
		assertPresent(option, "Missing reviews");
		const { dataset } = option;
		const records = yield* client.call((api) => api.publishing.records({ payload: dataset }));
		const [record] = records;
		assertPresent(record, "Missing review");
		expect(records).toEqual([
			{ text: true, id: record.id, percent: true, at: record.at, name: "Night train" },
		]);
		const prepare = (text: boolean, percent: boolean, id = record.id, images = false) =>
			client.call((api) =>
				api.publishing.prepare({
					payload: {
						images: false,
						details: false,
						title: "Film club",
						source: { kind: "page", id: movie.id },
						sections: [
							{ images, dataset, details: false, heading: "Friday", record: { id, text, percent } },
						],
					},
				}),
			);
		expect(yield* Effect.isFailure(prepare(false, false))).toBe(true);
		expect(yield* Effect.isFailure(prepare(true, true, "unknown"))).toBe(true);
		const [rating] = (yield* prepare(false, true)).content.items;
		assertPresent(rating, "Missing rating");
		expect(rating).toEqual({
			section: 1,
			image: null,
			percent: 82,
			detail: null,
			key: rating.key,
			format: "article",
			name: "Night train",
		});
		const [text] = (yield* prepare(true, false)).content.items;
		assertPresent(text, "Missing text");
		expect(text).toEqual({
			section: 1,
			image: null,
			key: text.key,
			format: "article",
			name: "Night train",
			detail: "The last shot stayed with me.",
		});
		const preview = yield* prepare(true, true, record.id, true);
		expect(preview.content.items[0]?.image).toStartWith("data:image/jpeg;base64,");
		const { url } = yield* client.call((api) =>
			api.publishing.publish({ payload: { preparation: preview.preparation } }),
		);
		const [page] = yield* client.call((api) => api.publishing.pages());
		assertPresent(page, "Missing page");
		const anon = getApiClient();
		const grant = yield* anon.call((api) =>
			api.visitors.exchange({ payload: { page: page.page, token: new URL(url).hash.slice(1) } }),
		);
		expect((yield* anon.call((api) => api.visitors.read({ payload: grant }))).items).toEqual(
			preview.content.items,
		);
	}),
);
