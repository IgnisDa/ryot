import { Effect } from "effect";

import { createAuthenticatedClient } from "~/fixtures/kernel";
import { diary } from "~/fixtures/kernel/trackers";
import { assertTaggedError } from "~/support/assertions";
import { expect, it } from "~/support/effect-test";

it.live("binds activation to a personal dry run and requires a new review after pausing", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const apps = yield* client.call((c) => Effect.succeed(c.applications));
		yield* apps.applyTracker({
			payload: yield* apps.previewTracker({
				payload: { design: diary, retired: false, expectedRevision: 0 },
			}),
		});
		const draft = {
			target: 1,
			id: "mine",
			message: "",
			kind: "goal",
			name: "Review",
			channelId: null,
			comparison: "below",
			questionName: "Entries",
			dueAt: "2099-01-01T00:00:00.000Z",
			question: { group: "entry", source: "t:" + diary.id },
		} as const;
		const { result, matches, fingerprint } = yield* apps.previewRule({ payload: draft });
		expect(matches).toBe(true);
		expect(result).toMatchObject({ total: 0, complete: true });
		expect((yield* apps.ruleLibrary()).rules).toEqual([]);
		const enable = { draft, revision: 0, fingerprint, kind: "enable" } as const;
		assertTaggedError(
			yield* Effect.flip(
				apps.changeRule({ payload: { ...enable, draft: { ...draft, target: 2 } } }),
			),
			"ApplicationConflict",
		);
		yield* apps.changeRule({ payload: enable });
		const other = yield* createAuthenticatedClient();
		expect((yield* other.client.call((c) => c.applications.ruleLibrary())).rules).toEqual([]);
		const pause = { revision: 1, id: draft.id, kind: "pause" } as const;
		yield* apps.changeRule({ payload: pause });
		assertTaggedError(
			yield* Effect.flip(apps.changeRule({ payload: pause })),
			"ApplicationConflict",
		);
		expect((yield* apps.ruleLibrary()).rules[0]).toMatchObject({ revision: 2, state: "paused" });
		assertTaggedError(
			yield* Effect.flip(apps.changeRule({ payload: { ...enable, revision: 2 } })),
			"ApplicationConflict",
		);
		const next = yield* apps.previewRule({ payload: draft });
		yield* apps.changeRule({ payload: { ...enable, revision: 2, fingerprint: next.fingerprint } });
		expect((yield* apps.ruleLibrary()).rules[0]).toMatchObject({ revision: 3, state: "active" });
	}),
);
