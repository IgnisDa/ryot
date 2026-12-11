import { Effect } from "effect";

import {
	type Client,
	createAuthenticatedClient,
	executeRyotQL,
	installPrivatePluginPackage,
	releasePrivatePlugin,
	requireRows,
	settledPrivateInstallation,
	testPluginManifest,
} from "~/fixtures/kernel";
import { requireString } from "~/support/assertions";
import { describe, expect, it } from "~/support/effect-test";

const entry = "backend/scripts/letters.sandbox.ts";

const lettersSource = `
import { defineQuery } from "@ryot-io/plugin-backend-sdk/query";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { defineQueryContract } from "@ryot-io/plugin-kit/ryotql";

export default defineQuery({
  slug: "letters",
  name: "Letters",
  title: "Letters",
  description: "Lists the first letters",
  contract: defineQueryContract({ result: { letters: Schema.Struct({ value: Schema.String }) } }),
  run: () => Effect.succeed({ letters: ["a", "b", "c", "d", "e"].map((value) => ({ value })) }),
});
`;

const installLettersPlugin = (client: Client) => {
	const manifest = testPluginManifest({
		pluginSlug: `e2e-computed-${crypto.randomUUID()}`,
		scripts: [
			{
				entry,
				kind: "query",
				name: "Letters",
				slug: "letters",
				capabilities: [],
				requiredPluginConfigKeys: [],
			},
		],
	});
	return Effect.acquireRelease(
		Effect.gen(function* () {
			const installed = yield* installPrivatePluginPackage({
				client,
				config: {},
				pluginPackage: { manifest, files: { [entry]: new TextEncoder().encode(lettersSource) } },
			});
			yield* settledPrivateInstallation(client, installed.id);
			return { installationId: installed.id, packageId: manifest.metadata.packageId };
		}),
		({ installationId }) => releasePrivatePlugin(client, installationId),
	);
};

describe("RyotQL computed queries", () => {
	it.live("pages a script's rows and continues each page at the first page's clock", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const plugin = yield* installLettersPlugin(client);
			const source = {
				scope: "user",
				kind: "plugin",
				query: "letters",
				packageId: plugin.packageId,
			} as const;

			const first = yield* executeRyotQL(client, { source, pages: { letters: { limit: 2 } } });
			const firstPage = requireRows(first.data["letters"], "letters");
			expect(firstPage.items).toEqual([{ value: "a" }, { value: "b" }]);
			expect(firstPage.pageInfo.hasMore).toBe(true);

			const second = yield* executeRyotQL(client, {
				source,
				pages: {
					letters: { limit: 2, after: requireString(firstPage.pageInfo.nextCursor, "cursor") },
				},
			});
			const secondPage = requireRows(second.data["letters"], "letters");
			expect(secondPage.items).toEqual([{ value: "c" }, { value: "d" }]);
			expect(second.execution?.now).toBe(first.execution?.now);

			const last = yield* executeRyotQL(client, {
				source,
				pages: {
					letters: { limit: 2, after: requireString(secondPage.pageInfo.nextCursor, "cursor") },
				},
			});
			expect(requireRows(last.data["letters"], "letters")).toMatchObject({
				items: [{ value: "e" }],
				pageInfo: { hasMore: false, nextCursor: null },
			});
		}),
	);
});
