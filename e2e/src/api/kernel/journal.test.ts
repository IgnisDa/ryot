import type { TrackerWrite } from "@ryot-io/contract/modules/applications/trackers";
import { randomUuid } from "@ryot-io/testing/random";
import { Effect } from "effect";

import {
	createAuthenticatedClient,
	exportAndDownloadBackup,
	restoreBackup,
} from "~/fixtures/kernel";
import {
	openLink,
	pageOf,
	previewPage,
	publishDraft,
	readMainLink,
	readShared,
	startPage,
} from "~/fixtures/kernel/publishing";
import { journalImage, places } from "~/fixtures/kernel/trackers";
import { createBuiltinMediaLifecycleFixture } from "~/fixtures/plugins/media";
import { assertCompleted, assertTaggedError, requirePresent } from "~/support/assertions";
import { expect, it } from "~/support/effect-test";
import { nowIso } from "~/support/time";

it.live(
	"restores original photos, distinct tastings and explicit trip links after merging two places",
	() =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const other = yield* createAuthenticatedClient();
			const apps = yield* client.call((api) => Effect.succeed(api.applications));
			const restored = yield* other.client.call((api) => Effect.succeed(api.applications));
			const design = Effect.fn(function* (map: boolean, expectedRevision: number) {
				yield* apps.applyTracker({
					payload: yield* apps.previewTracker({
						payload: { retired: false, expectedRevision, design: { ...places, map } },
					}),
				});
			});
			yield* design(true, 0);
			const write = Effect.fn(function* (
				change: typeof TrackerWrite.Type.change,
				trackerId: string = places.id,
			) {
				return yield* apps.writeTracker({
					payload: {
						change,
						trackerId,
						expectedRevision: 1,
						submittedAt: nowIso(),
						idempotencyKey: yield* randomUuid,
					},
				});
			});
			for (const id of ["a", "b"]) {
				yield* write({ id, revision: 0, kind: "item", name: "Corner Cafe" });
			}

			const payload = {
				id: "pic",
				mime: "image/jpeg",
				thumbnail: journalImage,
				original: Buffer.concat([
					Buffer.from([255, 216, 255, 254, 0, 6, 116, 101, 115, 116]),
					Buffer.from(journalImage, "base64").subarray(2),
				]).toString("base64"),
			} as const;
			yield* apps.uploadPhoto({ payload });
			yield* apps.uploadPhoto({ payload });
			const query = { id: "pic", size: "original" } as const;
			assertTaggedError(
				yield* Effect.flip(restored.photo({ query })),
				"ApplicationActionUnavailable",
			);
			const first = {
				id: "first",
				revision: 0,
				itemId: "a",
				kind: "entry",
				localDate: "2026-05-02",
				occurredAt: "2026-05-01T23:45:00.000Z",
			} as const;
			const tasting = { rating: 4, again: true, name: "Soup", id: "starter", favorite: false };
			const answers = {
				return: true,
				images: { ids: ["pic"], kind: "photos" },
				pin: { latitude: 59.32, kind: "location", longitude: 18.07 },
				dishes: {
					kind: "ratings",
					rows: [tasting, { ...tasting, rating: 3, id: "main", name: "Pasta", favorite: true }],
				},
			} as const;
			yield* write({ ...first, answers });
			const entryPage = (...include: string[]) =>
				pageOf([{ include, id: "entry", kind: "entry", entryId: first.id, keepUpdated: false }]);
			const suggested = yield* startPage(client, { kind: "entry", entryId: first.id });
			expect(suggested.sections).toMatchObject([{ include: ["name"], entryId: first.id }]);
			const answered = yield* previewPage(
				client,
				entryPage("answer/return", "answer/pin", "name", "date"),
			);
			const [details] = answered.content.sections;
			expect(details?.columns.map(({ id, type }) => [id, type])).toEqual([
				["name", "text"],
				["date", "date"],
				["answer/return", "boolean"],
				["answer/pin", "location"],
			]);
			expect(details?.items.map(({ values }) => values)).toEqual([
				{
					name: "Corner Cafe",
					date: first.localDate,
					"answer/return": true,
					"answer/pin": "59.32, 18.07",
				},
			]);
			const { page: sharedPage } = yield* publishDraft(client, entryPage("answer/images"));
			const { url } = yield* readMainLink(client, sharedPage);
			const grant = yield* openLink(sharedPage, url);
			const publicCopy = readShared(grant);
			const [published] = (yield* publicCopy).sections;
			expect(published?.items.map(({ part, values }) => ({ part, values }))).toEqual([
				{ values: {}, part: undefined },
				{ values: {}, part: "answer/images" },
			]);
			expect(published?.items[1]?.image).toStartWith("data:image/jpeg;base64,");
			const access = yield* apps.trackerAccess({ query: { entryId: first.id } });
			assertTaggedError(
				yield* Effect.flip(
					apps.setTrackerAccess({
						payload: {
							entryRevision: 1,
							entryId: first.id,
							revision: access.revision,
							grant: { keyId: null, fieldIds: ["images"] },
						},
					}),
				),
				"ApplicationActionUnavailable",
			);
			const corrected = {
				...answers,
				dishes: {
					...answers.dishes,
					rows: answers.dishes.rows.map((row) =>
						row.id === "starter" ? { ...row, rating: 5 } : row,
					),
				},
			};
			yield* write({ ...first, revision: 1, answers: corrected });
			const second = {
				...first,
				itemId: "b",
				id: "second",
				localDate: "2026-05-03",
				occurredAt: "2026-05-03T03:00:00.000Z",
			};
			assertTaggedError(
				yield* Effect.flip(write({ ...second, answers })),
				"ApplicationActionUnavailable",
			);
			yield* write({
				...second,
				answers: { dishes: { kind: "ratings", rows: [{ ...tasting, rating: 2, again: false }] } },
			});
			yield* write({ id: "a", into: "b", revision: 1, kind: "merge", intoRevision: 1 });
			yield* design(false, 1);
			const book = yield* createBuiltinMediaLifecycleFixture(client, { entitySchemaSlug: "book" });
			yield* client.call((c) =>
				c.events.create({
					payload: [
						{
							properties: {},
							entityId: book.entityId,
							occurredAt: first.occurredAt,
							eventSchemaSlug: book.completeEventSchemaSlug,
						},
					],
				}),
			);
			const timeline = (yield* apps.history({ query: {} })).entries;
			const completion = requirePresent(
				timeline.find((row) => row.href === "/e/" + book.entityId),
				"missing book",
			);
			const visit = requirePresent(
				timeline.find((row) => row.key === "t:first"),
				"missing visit",
			);
			expect(visit.photoIds).toEqual(["pic"]);
			expect(visit.localDate).toBe(first.localDate);
			const trip = {
				id: "trips",
				name: "Trips",
				entryName: "Day",
				itemName: "Trip",
				hintFieldId: null,
				itemTypeId: "trip",
				fields: [
					{
						options: [],
						kind: "links",
						maximum: null,
						id: "memories",
						retired: false,
						name: "Memories",
					},
				],
			} as const;
			yield* apps.applyTracker({
				payload: yield* apps.previewTracker({
					payload: { design: trip, retired: false, expectedRevision: 0 },
				}),
			});
			yield* write({ revision: 0, id: "summer", kind: "item", name: "Summer" }, trip.id);
			yield* write(
				{
					...first,
					id: "day",
					itemId: "summer",
					answers: {
						memories: {
							kind: "links",
							entries: [visit, completion].map(({ key, title }) => ({ key, title })),
						},
					},
				},
				trip.id,
			);
			const backup = yield* exportAndDownloadBackup(client);
			assertCompleted((yield* restoreBackup(other.client, backup.bytes)).run, "journal restore");
			const page = yield* restored.trackerPage({
				query: { itemId: "b", entryId: "second", trackerId: places.id, before: second.occurredAt },
			});
			expect(page.definition.map).toBe(false);
			expect(page.previous?.answers).toEqual(corrected);
			const [restoredCopy] = yield* other.client.call((api) => api.publishing.pages());
			expect(restoredCopy).toMatchObject({
				links: [],
				draft: true,
				address: null,
				audience: "private",
			});
			const prior = requirePresent(
				page.entries.find((entry) => entry.id === first.id),
				"Missing entry",
			);
			yield* apps.writeTracker({
				payload: {
					expectedRevision: 2,
					trackerId: places.id,
					submittedAt: nowIso(),
					idempotencyKey: yield* randomUuid,
					change: { id: first.id, kind: "delete-entry", revision: prior.revision },
				},
			});
			expect((yield* publicCopy).sections).toEqual([]);
			expect(page.entries.map((row) => row.localDate)).toEqual([second.localDate, first.localDate]);
			expect((yield* restored.photo({ query })).data).toBe(payload.original);
			expect((yield* restored.photo({ query: { ...query, size: "thumbnail" } })).data).toBe(
				journalImage,
			);
			const links = (yield* restored.trackerPage({ query: { trackerId: trip.id } })).entries[0]
				?.answers["memories"];
			const history = (yield* restored.history({ query: {} })).entries;
			expect(links).toEqual({
				kind: "links",
				entries: [
					{ key: visit.key, title: visit.title },
					{
						title: completion.title,
						key: requirePresent(
							history.find((row) => row.title === completion.title),
							"restored completion",
						).key,
					},
				],
			});
			yield* restored.applyTracker({
				payload: yield* restored.previewTracker({
					payload: { design: trip, retired: true, expectedRevision: 1 },
				}),
			});
			expect((yield* restored.history({ query: { key: visit.key } })).entries[0]?.photoIds).toEqual(
				["pic"],
			);
			yield* restored.applyTracker({
				payload: yield* restored.previewTracker({
					payload: { design: places, retired: false, expectedRevision: 2 },
				}),
			});
			expect(
				(yield* restored.trackerPage({ query: { trackerId: places.id } })).definition.map,
			).toBe(true);
		}),
);
