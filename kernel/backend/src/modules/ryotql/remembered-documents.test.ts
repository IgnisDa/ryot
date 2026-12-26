import { expect } from "bun:test";

import type { RyotQLDocument } from "@ryot-io/contract/modules/ryotql/authored";
import { RyotQLBadRequest } from "@ryot-io/contract/modules/ryotql/contract";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { makeRememberedDocuments } from "./remembered-documents";

const documentTitled = (title: string): RyotQLDocument => ({
	queries: {
		items: {
			from: { alias: "entity", table: "entity" },
			output: {
				orderBy: [],
				type: "rows",
				pagination: { limit: 1 },
				fields: [{ key: "title", expr: { value: title, type: "literal" } }],
			},
		},
	},
});

it.effect("keeps the other documents when one is larger than the whole memory", () =>
	Effect.gen(function* () {
		const small = documentTitled("small");
		const documents = makeRememberedDocuments(1000);
		const send = (userId: string, remember: string, document: RyotQLDocument) =>
			documents.resolve(userId, { remember, source: { document, kind: "inline" } });
		const recall = (userId: string, fingerprint: string) =>
			documents.resolve(userId, { source: { fingerprint, kind: "remembered" } });
		yield* send("one", "small", small);
		const large = documentTitled("x".repeat(1000));
		expect(yield* send("two", "large", large)).toEqual({
			source: { kind: "inline", document: large },
		});
		assertExitFails(
			yield* Effect.exit(recall("two", "large")),
			new RyotQLBadRequest({ reason: { code: "document-not-remembered" } }),
		);
		expect(yield* recall("one", "small")).toEqual({ source: { kind: "inline", document: small } });
	}),
);
