import { describe, expect } from "bun:test";

import { AuthoredPluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Schema } from "effect";

import { fitnessPlugin } from "./plugin";

describe("fitness calendar sources", () => {
	it.effect(
		"declares the workouts source with the contract shape",
		() =>
			Effect.gen(function* () {
				const calendarSources =
					(yield* Schema.decodeEffect(AuthoredPluginManifest.fields.calendarSources)(
						fitnessPlugin.calendarSources,
					)) ?? [];
				expect(
					calendarSources.map(({ art, slug, done, subject, startAt, caption, precision }) => ({
						art,
						done,
						slug,
						startAt,
						caption,
						precision,
						subject: subject.entityAlias,
					})),
				).toEqual([
					{
						art: undefined,
						done: undefined,
						slug: "workouts",
						subject: "workout",
						startAt: "startAt",
						precision: "instant",
						caption: {
							params: { count: "exerciseCount" },
							text: { key: "calendar-source.workouts.caption" },
						},
					},
				]);
				const [source] = calendarSources;
				expect(source?.query.from.alias).toBe(source?.subject.entityAlias);
				const output = source?.query.output;
				expect(
					output?.type === "rows" ? output.fields.flatMap((f) => ("key" in f ? [f.key] : [])) : [],
				).toEqual(["startAt", "exerciseCount"]);
			}),
		testTimeout,
	);
});
