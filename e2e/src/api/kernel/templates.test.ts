import { APPLICATION_HEADER } from "@ryot-io/contract/modules/applications/profiles";
import type { TemplatePlan } from "@ryot-io/contract/modules/applications/templates";
import type { TrackerWrite } from "@ryot-io/contract/modules/applications/trackers";
import { randomUuid } from "@ryot-io/testing/random";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { Effect } from "effect";

import { createAuthenticatedClient } from "~/fixtures/kernel";
import { places } from "~/fixtures/kernel/trackers";
import { assertTaggedError, requirePresent } from "~/support/assertions";
import { expect, it } from "~/support/effect-test";
import { nowIso } from "~/support/time";

it.live("keeps separately owned visits through installation, conflicting updates and removal", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const second = yield* createAuthenticatedClient();
		const author = yield* client.call((c) => Effect.succeed(c.applications));
		const owner = yield* second.client.call((c) => Effect.succeed(c.applications));
		yield* author.applyTracker({
			payload: yield* author.previewTracker({
				payload: { design: places, retired: false, expectedRevision: 0 },
			}),
		});
		const write = Effect.fn(function* (
			apps: typeof owner,
			trackerId: string,
			change: typeof TrackerWrite.Type.change,
		) {
			yield* apps.writeTracker({
				payload: {
					change,
					trackerId,
					expectedRevision: 1,
					submittedAt: nowIso(),
					idempotencyKey: yield* randomUuid,
				},
			});
		});
		yield* write(author, places.id, {
			revision: 0,
			kind: "item",
			id: "private",
			name: "Author only",
		});
		const template = yield* author.exportTemplate({ query: { trackerId: places.id } });
		expect(stableStringify(template)).not.toContain("Author only");
		expect(template.design.fields.map((f) => f.id)).not.toContain("notes");
		assertTaggedError(
			yield* Effect.flip(owner.exportTemplate({ query: { trackerId: places.id } })),
			"ApplicationActionUnavailable",
		);
		const plan: TemplatePlan = {
			template,
			pin: true,
			appId: null,
			start: "home",
			theme: "dark",
			name: "My trips",
		};
		const { fingerprint } = yield* owner.previewTemplate({ payload: plan });
		expect(yield* owner.trackers()).toEqual([]);
		assertTaggedError(
			yield* Effect.flip(
				owner.applyTemplate({ payload: { fingerprint, plan: { ...plan, pin: false } } }),
			),
			"ApplicationConflict",
		);
		const { id } = yield* owner.applyTemplate({ payload: { plan, fingerprint } });
		assertTaggedError(
			yield* Effect.flip(owner.applyTemplate({ payload: { plan, fingerprint } })),
			"ApplicationConflict",
		);
		const installed = requirePresent((yield* owner.trackers())[0], "installed tracker");
		const trackerId = installed.id;
		const query = { trackerId };
		expect((yield* owner.trackerPage({ query })).items).toEqual([]);
		const notes = requirePresent(
			installed.fields.find((f) => f.name === "Notes"),
			"notes field",
		);
		yield* write(owner, trackerId, { id: "mine", revision: 0, kind: "item", name: "Local café" });
		yield* write(owner, trackerId, {
			id: "visit",
			revision: 0,
			kind: "entry",
			itemId: "mine",
			occurredAt: nowIso(),
			answers: { [notes.id]: "My visit" },
		});
		const personalNotes = { ...notes, name: "My thoughts" };
		const design = {
			...template.design,
			id: trackerId,
			itemTypeId: installed.itemTypeId,
			fields: installed.fields.map((f) => (f.id === notes.id ? personalNotes : f)),
		};
		yield* owner.applyTracker({
			payload: yield* owner.previewTracker({
				payload: { design, retired: false, expectedRevision: 1 },
			}),
		});
		const revised = {
			...places,
			fields: [
				...places.fields.map((f) =>
					f.id === "notes" ? { ...notes, id: "notes", name: "Comments" } : f,
				),
				{ ...notes, id: "extra", name: "Weather" },
			],
		};
		yield* author.applyTracker({
			payload: yield* author.previewTracker({
				payload: { retired: false, design: revised, expectedRevision: 1 },
			}),
		});
		const newer = yield* author.exportTemplate({ query: { trackerId: places.id } });
		const update = { ...plan, appId: id, template: { ...newer, permissions: { report: true } } };
		const preview = yield* owner.previewTemplate({ payload: update });
		expect(preview.conflicts).toEqual(["My thoughts"]);
		expect(preview.added).toEqual(["Weather"]);
		expect(preview.newReport).toBe(true);
		yield* owner.applyTemplate({ payload: { plan: update, fingerprint: preview.fingerprint } });
		expect((yield* owner.ruleLibrary()).rules).toEqual([]);
		const installedApp = yield* second.client.call((c) => Effect.succeed(c.applications), {
			[APPLICATION_HEADER]: id,
		});
		const state = yield* installedApp.arrangement();
		expect(state.pinnedActions).toEqual(["t:" + trackerId]);
		yield* installedApp.undoHome({
			payload: {
				submittedAt: nowIso(),
				expectedRevision: state.revision,
				idempotencyKey: yield* randomUuid,
			},
		});
		const undone = yield* owner.trackerPage({ query });
		expect(undone.definition.fields.find((f) => f.name === "Weather")?.retired).toBe(true);
		expect(undone.entries[0]?.answers).toEqual({ [notes.id]: "My visit" });
		const retry = yield* owner.previewTemplate({ payload: update });
		expect(retry.newReport).toBe(true);
		yield* owner.applyTemplate({ payload: { plan: update, fingerprint: retry.fingerprint } });
		const profile = requirePresent(
			(yield* owner.appDirectory()).apps.find((app) => app.id === id),
			"updated app",
		);
		expect(profile.templateSource).toBe(template.source);
		expect(profile.theme).toBe("dark");
		expect((yield* author.trackerPage({ query: { trackerId: places.id } })).entries).toEqual([]);
		yield* author.applyTracker({
			payload: yield* author.previewTracker({
				payload: { retired: true, design: revised, expectedRevision: 2 },
			}),
		});
		yield* owner.changeApp({ payload: { id, kind: "remove", revision: profile.revision } });
		const page = yield* owner.trackerPage({ query });
		const labels = page.definition.fields.filter((f) => !f.retired).map((f) => f.name);
		expect(labels).toContain("Weather");
		expect(labels).toContain("My thoughts");
		expect(page.entries[0]?.answers).toEqual({ [notes.id]: "My visit" });
	}),
);
