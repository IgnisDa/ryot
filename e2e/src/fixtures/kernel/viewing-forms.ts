import { randomUuid } from "@ryot-io/testing/random";
import { Effect } from "effect";

import type { Client } from "~/fixtures/kernel";
import { requirePresent } from "~/support/assertions";
import { nowIso } from "~/support/time";

export const configureViewingForms = Effect.fn(function* (client: Client) {
	const apps = yield* client.call((api) => Effect.succeed(api.applications));
	const initial = yield* apps.arrangement();
	const { key } = requirePresent(
		initial.catalog.find((row) => row.slug === "all-movies"),
		"Movies",
	);
	const { scope } = requirePresent(
		(yield* apps.trackerFields({ query: { key } })).find((row) =>
			row.scope.endsWith(":movie:complete"),
		),
		"viewing",
	);
	const field = {
		options: [],
		kind: "text",
		maximum: null,
		retired: false,
		id: "companion",
		name: "Watched with",
	} as const;
	const fields = [field];
	yield* apps.updateTrackerFields({ payload: { key, scope, fields, revision: 0 } });
	const rule = { when: null, hidden: false, initial: null, required: true, fieldId: field.id };
	const presets = [
		{ name: "", id: "default", rules: [rule] },
		{ id: "alone", name: "Solo", rules: [{ ...rule, hidden: true, required: false }] },
	];
	const edit = yield* apps.editForms({
		payload: {
			key,
			scope,
			presets,
			submittedAt: nowIso(),
			idempotencyKey: yield* randomUuid,
			expectedRevision: initial.revision,
		},
	});
	return { key, edit, scope, field, initial, presets };
});
