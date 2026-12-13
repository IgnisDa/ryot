import { mediaPlugin } from "@ryot-io/media-plugin";
import { randomUuid } from "@ryot-io/testing/random";
import { Effect } from "effect";

import {
	createAuthenticatedClient,
	exportAndDownloadBackup,
	restoreBackup,
} from "~/fixtures/kernel";
import { findPluginInstallationByPackage } from "~/fixtures/kernel/plugins";
import { configureViewingForms } from "~/fixtures/kernel/viewing-forms";
import { createBuiltinMediaLifecycleFixture } from "~/fixtures/plugins/media";
import { assertCompleted, assertTaggedError, requirePresent } from "~/support/assertions";
import { expect, it } from "~/support/effect-test";
import { nowIso } from "~/support/time";

it.live(
	"commits distinct private answers to two viewings, rejects a stale form and restores presets",
	() =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const apps = yield* client.call((api) => Effect.succeed(api.applications));
			const movie = yield* createBuiltinMediaLifecycleFixture(client, {
				entitySchemaSlug: "movie",
			});
			const packageId = mediaPlugin.metadata.packageId;
			const { contentHash } = yield* findPluginInstallationByPackage(client, {
				packageId,
				scope: "system",
			});
			const { key, edit, scope, field, initial, presets } = yield* configureViewingForms(client);
			const request = Effect.fn(function* () {
				const submittedAt = nowIso();
				const idempotencyKey = yield* randomUuid;
				const input = {
					submittedAt,
					submissionId: idempotencyKey,
					entry: { kind: "complete", when: { kind: "now" }, entityId: movie.entityId },
				};
				return {
					input,
					packageId,
					contentHash,
					submittedAt,
					idempotencyKey,
					operationSlug: "media-activity-log",
				};
			});
			const first = yield* request();
			const query = { packageId, input: first.input, operationSlug: first.operationSlug };
			const form = requirePresent(yield* apps.captureForm({ payload: query }), "viewing form");
			expect(form.presets).toEqual(presets);
			const capture = {
				key,
				scope,
				presetId: "default",
				revision: form.revision,
				answers: { companion: "Maya" },
			};
			const payload = { ...first, capture };
			const saved = yield* apps.captureOperation({ payload });
			expect(yield* apps.captureOperation({ payload })).toEqual(saved);
			assertTaggedError(
				yield* Effect.flip(
					apps.captureOperation({
						payload: { ...payload, capture: { ...capture, answers: { companion: "Lee" } } },
					}),
				),
				"PluginRequestError",
			);
			const second = yield* apps.captureOperation({
				payload: { ...(yield* request()), capture: { ...capture, answers: {}, presetId: "alone" } },
			});
			const read = Effect.fn(function* () {
				return (yield* apps.history({ query: {} })).entries.filter(
					(row) =>
						row.item?.target.id === movie.entityId &&
						row.event?.fields.some((f) => f.id === field.id),
				);
			});
			const entries = yield* read();
			expect(entries).toHaveLength(2);
			expect(
				entries.find((row) => row.event?.target.id === saved.committed.events[0]?.eventId)?.event
					?.answers,
			).toEqual(capture.answers);
			expect(
				entries.find((row) => row.event?.target.id === second.committed.events[0]?.eventId)?.event
					?.answers,
			).toEqual({});
			for (const invalid of [
				{ ...capture, answers: {} },
				{ ...capture, revision: 0 },
				{ ...capture, presetId: "alone" },
			]) {
				assertTaggedError(
					yield* Effect.flip(
						apps.captureOperation({ payload: { ...(yield* request()), capture: invalid } }),
					),
					"ApplicationConflict",
				);
			}
			expect(yield* read()).toHaveLength(2);
			const layout = {
				pages: [key],
				actions: null,
				summaries: [],
				mode: "focused",
				sections: ["pages", "actions"],
			} as const;
			const arrange = {
				layout,
				submittedAt: nowIso(),
				expectedRevision: edit.revision,
				idempotencyKey: yield* randomUuid,
			};
			const focused = yield* apps.editLayout({ payload: arrange });
			expect(yield* apps.editLayout({ payload: arrange })).toEqual(focused);
			expect((yield* apps.arrangement()).active).toEqual(initial.active);
			const backup = yield* exportAndDownloadBackup(client);
			const other = yield* createAuthenticatedClient();
			assertCompleted((yield* restoreBackup(other.client, backup.bytes)).run, "restore forms");
			const restored = yield* other.client.call((api) => api.applications.arrangement());
			const mapped = requirePresent(
				restored.catalog.find((row) => row.slug === "all-movies"),
				"restored Movies",
			);
			expect(restored.forms).toEqual([{ scope, presets, key: mapped.key }]);
			expect(restored.layout).toEqual({ ...layout, pages: [mapped.key] });
			const restoredHistory = yield* other.client.call((api) =>
				api.applications.history({ query: {} }),
			);
			const viewings = restoredHistory.entries.filter((row) =>
				row.event?.fields.some((f) => f.id === field.id),
			);
			expect(viewings).toHaveLength(2);
			expect(viewings.map((row) => row.event?.answers)).toContainEqual(capture.answers);
			expect(viewings.map((row) => row.event?.answers)).toContainEqual({});
			yield* apps.undoHome({
				payload: {
					submittedAt: nowIso(),
					idempotencyKey: yield* randomUuid,
					expectedRevision: focused.revision,
				},
			});
			expect((yield* apps.arrangement()).layout).toBeUndefined();
		}),
);

it.live("loads a summary outside navigation only when chosen on Home", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const apps = yield* client.call((api) => Effect.succeed(api.applications));
		const initial = yield* apps.arrangement();
		const { key } = requirePresent(
			initial.catalog.find((row) => row.slug === "all-books"),
			"Books",
		);
		const empty = yield* apps.replaceSelection({
			payload: {
				selection: [],
				submittedAt: nowIso(),
				idempotencyKey: yield* randomUuid,
				expectedRevision: initial.revision,
			},
		});
		assertTaggedError(
			yield* Effect.flip(apps.summary({ query: { key } })),
			"ApplicationActionUnavailable",
		);
		yield* apps.editLayout({
			payload: {
				submittedAt: nowIso(),
				expectedRevision: empty.revision,
				idempotencyKey: yield* randomUuid,
				layout: {
					pages: [],
					actions: null,
					mode: "journal",
					summaries: [key],
					sections: ["summaries"],
				},
			},
		});
		expect(yield* apps.summary({ query: { key } })).toEqual({ item: null });
		expect((yield* apps.arrangement()).active).toEqual([]);
	}),
);
