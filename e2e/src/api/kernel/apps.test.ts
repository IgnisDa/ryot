import {
	APPLICATION_HEADER,
	type AppSettings,
} from "@ryot-io/contract/modules/applications/profiles";
import { randomUuid } from "@ryot-io/testing/random";
import { Effect } from "effect";

import { createAuthenticatedClient } from "~/fixtures/kernel";
import { copyPersonal } from "~/fixtures/kernel/apps";
import { configureViewingForms } from "~/fixtures/kernel/viewing-forms";
import { seedWeeks } from "~/fixtures/kernel/weekly-history";
import { assertTaggedError, requirePresent } from "~/support/assertions";
import { expect, it } from "~/support/effect-test";
import { nowIso } from "~/support/time";

it.live("keeps app layouts and interpretations independent over the same workouts", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		yield* seedWeeks(client);
		const apps = yield* client.call((api) => Effect.succeed(api.applications));
		const initial = yield* apps.arrangement();
		const tracker = requirePresent(
			initial.catalog.find((d) => d.slug === "all-workouts"),
			"Workouts",
		).key;
		const source = requirePresent(
			(yield* apps.questionLibrary()).sources.find((s) => s.role === "session"),
			"sessions",
		).key;
		const settings: AppSettings = {
			name: "Gym",
			theme: "dark",
			readOnly: false,
			start: "session",
			rule: { name: "Training weeks", question: { source, group: "week" } },
		};
		const { id } = yield* apps.changeApp({
			payload: { tracker, settings, kind: "create", copyFrom: null, id: yield* randomUuid },
		});
		const headers = { [APPLICATION_HEADER]: id };
		const gym = yield* client.call((api) => Effect.succeed(api.applications), headers);
		const state = yield* gym.arrangement();
		expect(state.active).toEqual([tracker]);
		expect(state.applicationId).toBe(id);
		const payload = {
			selection: [],
			submittedAt: nowIso(),
			expectedRevision: state.revision,
			idempotencyKey: yield* randomUuid,
		};
		const edited = yield* gym.replaceSelection({ payload });
		expect(yield* gym.replaceSelection({ payload })).toEqual(edited);
		expect((yield* apps.arrangement()).selection).toBeNull();
		const profile = requirePresent(
			(yield* apps.appDirectory()).apps.find((a) => a.id === id),
			"Gym",
		);
		const week = yield* gym.runQuestion({
			payload: { question: requirePresent(profile.rule, "weekly rule").question },
		});
		const month = yield* apps.runQuestion({ payload: { question: { source, group: "month" } } });
		expect(week.rows.map((r) => r.count).sort((a, b) => a - b)).toEqual([2, 3]);
		expect(month.rows.map((r) => r.count)).toEqual([5]);
		expect(week.rows.flatMap((r) => r.evidence.map((e) => e.key)).sort()).toEqual(
			month.rows.flatMap((r) => r.evidence.map((e) => e.key)).sort(),
		);
		const copy = yield* apps.changeApp({
			payload: {
				copyFrom: id,
				tracker: null,
				kind: "create",
				id: yield* randomUuid,
				settings: { ...settings, readOnly: true, name: "Spectator" },
			},
		});
		const viewer = yield* client.call((api) => Effect.succeed(api.applications), {
			[APPLICATION_HEADER]: copy.id,
		});
		expect((yield* viewer.arrangement()).active).toEqual([]);
		assertTaggedError(yield* Effect.flip(viewer.replaceSelection({ payload })), "ReadOnlyFrame");
		const other = yield* createAuthenticatedClient();
		assertTaggedError(
			yield* Effect.flip(other.client.call((api) => api.applications.arrangement(), headers)),
			"ApplicationActionUnavailable",
		);
		assertTaggedError(
			yield* Effect.flip(
				apps.changeApp({ payload: { id, kind: "remove", revision: state.revision } }),
			),
			"ApplicationConflict",
		);
		yield* apps.changeApp({ payload: { id, kind: "remove", revision: profile.revision } });
		assertTaggedError(yield* Effect.flip(gym.arrangement()), "ApplicationActionUnavailable");
		expect((yield* viewer.arrangement()).active).toEqual([]);
		expect(yield* apps.runQuestion({ payload: { question: { source, group: "month" } } })).toEqual(
			month,
		);
		expect((yield* apps.arrangement()).active).toEqual(initial.active);
	}),
);

it.live("copies form structure once and keeps later edits local to each app", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const { key, scope, presets } = yield* configureViewingForms(client);
		const { headers } = yield* copyPersonal(client);
		const personal = yield* client.call((api) => Effect.succeed(api.applications));
		const copy = yield* client.call((api) => Effect.succeed(api.applications), headers);
		const current = yield* copy.arrangement();
		expect(current.forms).toEqual([{ key, scope, presets }]);
		yield* copy.editForms({
			payload: {
				key,
				scope,
				presets: [],
				submittedAt: nowIso(),
				idempotencyKey: yield* randomUuid,
				expectedRevision: current.revision,
			},
		});
		expect((yield* copy.arrangement()).forms).toEqual([]);
		expect((yield* personal.arrangement()).forms).toEqual(current.forms);
	}),
);
