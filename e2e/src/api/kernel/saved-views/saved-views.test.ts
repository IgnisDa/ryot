import { Effect } from "effect";

import { createAuthenticatedClient, findBuiltinSavedView } from "~/fixtures/kernel";
import { findMediaEntitySchema } from "~/fixtures/plugins/media";
import { requirePresent } from "~/support/assertions";
import { describe, expect, it } from "~/support/effect-test";

describe("saved view definitions", () => {
	it.live("stores shipped media views with a canonical renderer, settings, and data source", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const { schema } = yield* findMediaEntitySchema(client, "book");
			const pluginId = requirePresent(
				schema.reference.owner.kind === "plugin" ? schema.reference.owner.pluginId : undefined,
				"Media book schema must have a plugin owner",
			);
			const allBooks = yield* findBuiltinSavedView(client, {
				pluginId,
				kind: "plugin",
				slug: "all-books",
			});

			expect(allBooks.renderer).toEqual({ kind: "kernel", name: "entity-browser" });
			expect(allBooks.settings).toMatchObject({
				pageSize: 20,
				defaultLayout: "grid",
				sourceName: "savedView",
				layouts: ["grid", "list", "table"],
				subject: {
					entityAlias: "entity",
					schemas: [{ slug: "book", owner: { pluginId, kind: "plugin" } }],
				},
			});
			expect(allBooks.dataSources?.queries.savedView).toMatchObject({
				from: { alias: "entity", table: "entity" },
				output: { type: "rows", pagination: { limit: 20 } },
			});
		}),
	);
});
