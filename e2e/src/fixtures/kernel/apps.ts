import { APPLICATION_HEADER } from "@ryot-io/contract/modules/applications/profiles";
import { randomUuid } from "@ryot-io/testing/random";
import { Effect } from "effect";

import type { Client } from "./auth";

export const copyPersonal = Effect.fn(function* (client: Client) {
	const personal = yield* client.call((api) => Effect.succeed(api.applications));
	const source = yield* personal.arrangement();
	const { id } = yield* personal.changeApp({
		payload: {
			tracker: null,
			kind: "create",
			id: yield* randomUuid,
			copyFrom: source.applicationId,
			settings: { rule: null, start: "home", name: "Second", readOnly: false, theme: "inherit" },
		},
	});
	return { id, headers: { [APPLICATION_HEADER]: id } };
});
