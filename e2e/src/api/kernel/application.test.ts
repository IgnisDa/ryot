import { randomUuid } from "@ryot-io/testing/random";
import { Effect } from "effect";

import { createAuthenticatedClient } from "~/fixtures/kernel";
import { assertTaggedError, requirePresent } from "~/support/assertions";
import { expect, it } from "~/support/effect-test";
import { nowIso } from "~/support/time";

it.live(
	"keeps empty, default and ordered selections distinct and rejects stale or foreign placements",
	() =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const apps = yield* client.call((api) => Effect.succeed(api.applications));
			const initial = yield* apps.arrangement();
			expect(initial.selection).toBeNull();
			const books = requirePresent(
				initial.catalog.find((row) => row.slug === "all-books"),
				"Books",
			);
			const workouts = requirePresent(
				initial.catalog.find((row) => row.slug === "all-workouts"),
				"Workouts",
			);
			const payload = {
				submittedAt: nowIso(),
				idempotencyKey: yield* randomUuid,
				expectedRevision: initial.revision,
				selection: [workouts.key, books.key],
			};
			const saved = yield* apps.replaceSelection({ payload });
			expect(yield* apps.replaceSelection({ payload })).toEqual(saved);
			expect((yield* apps.arrangement()).active).toEqual(payload.selection);
			for (const key of payload.selection) {
				expect(yield* apps.summary({ query: { key } })).toEqual({ item: null });
			}
			assertTaggedError(
				yield* Effect.flip(
					apps.replaceSelection({
						payload: { ...payload, selection: [], idempotencyKey: yield* randomUuid },
					}),
				),
				"ApplicationConflict",
			);
			const other = yield* createAuthenticatedClient();
			assertTaggedError(
				yield* Effect.flip(
					other.client.call((api) => api.applications.replaceSelection({ payload })),
				),
				"ApplicationActionUnavailable",
			);
			const empty = yield* apps.replaceSelection({
				payload: {
					...payload,
					selection: [],
					expectedRevision: saved.revision,
					idempotencyKey: yield* randomUuid,
				},
			});
			expect((yield* apps.arrangement()).active).toEqual([]);
			assertTaggedError(
				yield* Effect.flip(apps.summary({ query: { key: books.key } })),
				"ApplicationActionUnavailable",
			);
			const undone = yield* apps.undoHome({
				payload: {
					submittedAt: nowIso(),
					expectedRevision: empty.revision,
					idempotencyKey: yield* randomUuid,
				},
			});
			expect((yield* apps.arrangement()).active).toEqual(payload.selection);
			yield* apps.replaceSelection({
				payload: {
					...payload,
					selection: null,
					expectedRevision: undone.revision,
					idempotencyKey: yield* randomUuid,
				},
			});
			expect((yield* apps.arrangement()).active).toEqual(initial.active);
		}),
);

it.live("keeps page preferences across navigation undo and separate from another account", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const apps = yield* client.call((api) => Effect.succeed(api.applications));
		const initial = yield* apps.arrangement();
		const { href, key } = requirePresent(
			initial.catalog.find((row) => row.slug === "all-books"),
			"Books",
		);
		const read = () => apps.pagePreference({ query: { href } });
		expect(yield* read()).toEqual({ key, sort: null, layout: null });
		yield* apps.updatePagePreference({ payload: { key, layout: "list" } });
		const edit = yield* apps.replaceSelection({
			payload: {
				expectedRevision: initial.revision,
				selection: [],
				submittedAt: nowIso(),
				idempotencyKey: yield* randomUuid,
			},
		});
		yield* apps.updatePagePreference({ payload: { key, sort: "name-desc" } });
		yield* apps.undoHome({
			payload: {
				expectedRevision: edit.revision,
				submittedAt: nowIso(),
				idempotencyKey: yield* randomUuid,
			},
		});
		expect(yield* read()).toEqual({ key, layout: "list", sort: "name-desc" });
		const other = yield* createAuthenticatedClient();
		assertTaggedError(
			yield* Effect.flip(
				other.client.call((api) =>
					api.applications.updatePagePreference({ payload: { key, sort: "name-asc" } }),
				),
			),
			"ApplicationActionUnavailable",
		);
		yield* apps.updatePagePreference({ payload: { key, sort: null } });
		expect(yield* read()).toEqual({ key, layout: "list", sort: null });
	}),
);
