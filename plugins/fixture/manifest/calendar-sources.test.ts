import { describe, expect } from "bun:test";

import { AuthoredPluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { objectContaining } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Schema } from "effect";

import { fixturePlugin } from "./plugin";

describe("fixture calendar sources", () => {
	it.effect(
		"declares one instant Pokemon source that the manifest schema accepts",
		() =>
			Effect.gen(function* () {
				const sources = yield* Schema.decodeEffect(AuthoredPluginManifest.fields.calendarSources)(
					fixturePlugin.calendarSources,
				);
				expect(sources).toEqual<unknown>([
					objectContaining({
						startAt: "addedAt",
						precision: "instant",
						slug: "pokemon-added",
						subject: {
							entityAlias: "entity",
							schemas: [{ slug: "pokemon", owner: { kind: "self" } }],
						},
						caption: {
							params: { source: "source" },
							text: { key: "calendar-source.pokemon-added.caption" },
						},
					}),
				]);
				expect(sources?.[0]).not.toHaveProperty("art");
				expect(sources?.[0]).not.toHaveProperty("done");
			}),
		testTimeout,
	);
});
