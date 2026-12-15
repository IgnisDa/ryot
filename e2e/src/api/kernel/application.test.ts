import { randomUuid } from "@ryot-io/testing/random";
import { Effect } from "effect";

import { createAuthenticatedClient } from "~/fixtures/kernel";
import { updatePluginState } from "~/fixtures/kernel/plugins";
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
			expect(initial.active).toContain(
				requirePresent(
					initial.catalog.find((row) => row.slug === "calendar"),
					"Calendar",
				).key,
			);
			expect(yield* apps.journal()).toEqual({ recent: [] });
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
			const { revision, applicationId } = requirePresent(empty.latestChange, "Navigation change");
			const undone = yield* apps.revertChange({
				payload: {
					revision,
					applicationId,
					submittedAt: nowIso(),
					idempotencyKey: yield* randomUuid,
				},
			});
			expect(undone.latestChange).toBeNull();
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

it.live("keeps page preferences across a navigation undo and separate from another account", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const apps = yield* client.call((api) => Effect.succeed(api.applications));
		const initial = yield* apps.arrangement();
		const { key, href } = requirePresent(
			initial.catalog.find((row) => row.slug === "all-books"),
			"Books",
		);
		const read = () => apps.pagePreference({ query: { href } });
		expect(yield* read()).toEqual({ key, sort: null, layout: null });
		yield* apps.updatePagePreference({ payload: { key, layout: "list" } });
		const edit = yield* apps.replaceSelection({
			payload: {
				selection: [],
				submittedAt: nowIso(),
				idempotencyKey: yield* randomUuid,
				expectedRevision: initial.revision,
			},
		});
		yield* apps.updatePagePreference({ payload: { key, sort: "name-desc" } });
		const { revision, applicationId } = requirePresent(edit.latestChange, "Navigation change");
		yield* apps.revertChange({
			payload: {
				revision,
				applicationId,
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
		expect(yield* read()).toEqual({ key, sort: null, layout: "list" });
	}),
);

it.live("pins a tracker independently of its visibility and restores pins on undo", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const apps = yield* client.call((api) => Effect.succeed(api.applications));
		const initial = yield* apps.arrangement();
		const interests = ["all-movies", "all-books", "all-workouts", "all-measurements"];
		const selection = interests.map(
			(slug) =>
				requirePresent(
					initial.catalog.find((row) => row.slug === slug && row.tracker),
					slug,
				).key,
		);
		const key = requirePresent(selection[0], "Movies");
		const edit = yield* apps.replaceSelection({
			payload: {
				selection,
				submittedAt: nowIso(),
				idempotencyKey: yield* randomUuid,
				expectedRevision: initial.revision,
			},
		});
		const pin = {
			key,
			pinned: true,
			submittedAt: nowIso(),
			expectedRevision: edit.revision,
			idempotencyKey: yield* randomUuid,
		};
		const saved = yield* apps.pinAction({ payload: pin });
		expect(yield* apps.pinAction({ payload: pin })).toEqual(saved);
		assertTaggedError(
			yield* Effect.flip(
				apps.pinAction({ payload: { ...pin, idempotencyKey: yield* randomUuid } }),
			),
			"ApplicationConflict",
		);
		const unpin = yield* apps.pinAction({
			payload: {
				...pin,
				pinned: false,
				expectedRevision: saved.revision,
				idempotencyKey: yield* randomUuid,
			},
		});
		expect((yield* apps.arrangement()).pinnedActions).toEqual([]);
		const unpinned = requirePresent(unpin.latestChange, "Unpin change");
		const revert = {
			submittedAt: nowIso(),
			revision: unpinned.revision,
			idempotencyKey: yield* randomUuid,
			applicationId: unpinned.applicationId,
		};
		const undo = yield* apps.revertChange({ payload: revert });
		expect(yield* apps.revertChange({ payload: revert })).toEqual(undo);
		expect((yield* apps.arrangement()).pinnedActions).toEqual([key]);
		assertTaggedError(
			yield* Effect.flip(
				apps.revertChange({ payload: { ...revert, idempotencyKey: yield* randomUuid } }),
			),
			"ApplicationConflict",
		);
		const hidden = yield* apps.replaceSelection({
			payload: {
				submittedAt: nowIso(),
				selection: selection.slice(1),
				expectedRevision: undo.revision,
				idempotencyKey: yield* randomUuid,
			},
		});
		const current = yield* apps.arrangement();
		expect(current.active).toEqual(selection.slice(1));
		expect(current.pinnedActions).toEqual([key]);
		assertTaggedError(
			yield* Effect.flip(
				apps.pinAction({
					payload: { ...pin, idempotencyKey: yield* randomUuid, expectedRevision: hidden.revision },
				}),
			),
			"ApplicationActionUnavailable",
		);
	}),
);

it.live("pauses access to a tracker without discarding its action or fields", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const apps = yield* client.call((api) => Effect.succeed(api.applications));
		const initial = yield* apps.arrangement();
		const { key, installationId } = requirePresent(
			initial.catalog.find((row) => row.slug === "all-movies"),
			"Movies",
		);
		const installation = requirePresent(installationId, "Media");
		const query = { key };
		const targets = yield* apps.trackerFields({ query });
		const target = requirePresent(targets[0], "field target");
		const fields = [
			{ id: "note", options: [], kind: "text", name: "Note", maximum: null, retired: false },
		] as const;
		const updated = yield* apps.updateTrackerFields({
			payload: { key, fields, scope: target.scope, revision: target.revision },
		});
		yield* apps.pinAction({
			payload: {
				key,
				pinned: true,
				submittedAt: nowIso(),
				idempotencyKey: yield* randomUuid,
				expectedRevision: initial.revision,
			},
		});
		yield* updatePluginState(client, installation, { isHidden: true });
		expect((yield* apps.arrangement()).catalog.some((row) => row.key === key)).toBe(false);
		assertTaggedError(
			yield* Effect.flip(apps.trackerFields({ query })),
			"ApplicationActionUnavailable",
		);
		yield* updatePluginState(client, installation, { isHidden: false });
		expect((yield* apps.arrangement()).pinnedActions).toContain(key);
		expect(yield* apps.trackerFields({ query })).toEqual(updated);
	}),
);
