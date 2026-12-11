import { describe, expect } from "bun:test";

import { RyotQLDocument } from "@ryot-io/contract/modules/ryotql/language";
import { defineSandboxTestHost, runSandboxTestScript } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { objectContaining } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import { execution } from "../../tests/backend/automations/automation-test-utils";
import { recordingEpisodeQueries } from "../../tests/backend/episode-queries";
import { ryotqlDocumentNodes } from "../../tests/ryotql-test-utils";
import definition from "./resolve-episodes.sandbox";

const createHost = (responses: string[][]) => {
	const { documents, executeRyotql } = recordingEpisodeQueries(responses);
	return { documents, host: defineSandboxTestHost(definition.manifest, { executeRyotql }) };
};

const showRef = {
	kind: "show",
	seasonNumber: 2,
	episodeNumber: 3,
	parentEntityId: "show-1",
} as const;
const seasonRef = { seasonNumber: 2, kind: "show-season", parentEntityId: "show-1" } as const;
const podcastRef = { kind: "podcast", episodeNumber: 7, parentEntityId: "podcast-1" } as const;
const podcastTitleRef = {
	kind: "podcast-title",
	episodeTitle: "Pilot",
	parentEntityId: "podcast-1",
} as const;

describe("resolve episodes query", () => {
	it.live(
		"builds a relational show query with explicit episode, season, and show joins",
		() =>
			Effect.gen(function* () {
				const { host, documents } = createHost([["episode-1"]]);

				expect(yield* runSandboxTestScript(definition, showRef, host, execution)).toEqual({
					items: [{ entityId: "episode-1" }],
				});
				const query = documents[0]?.queries["episodes"];
				expect(query).toMatchObject({
					from: { table: "entity", alias: "episode" },
					output: { type: "rows", pagination: { limit: 2 } },
				});
				for (const alias of ["seasonEpisode", "season", "showSeason", "show"]) {
					expect(ryotqlDocumentNodes(query)).toContainEqual(objectContaining({ alias }));
				}
			}),
		testTimeout,
	);

	it.live(
		"builds a relational podcast query with the podcast episode join",
		() =>
			Effect.gen(function* () {
				const { host, documents } = createHost([["episode-9"]]);

				expect(yield* runSandboxTestScript(definition, podcastRef, host, execution)).toEqual({
					items: [{ entityId: "episode-9" }],
				});
				const query = documents[0]?.queries["episodes"];
				for (const alias of ["podcastEpisode", "podcast"]) {
					expect(ryotqlDocumentNodes(query)).toContainEqual(objectContaining({ alias }));
				}
			}),
		testTimeout,
	);

	it.live(
		"resolves a podcast episode by exact title within its podcast",
		() =>
			Effect.gen(function* () {
				const { host, documents } = createHost([["episode-1"]]);

				expect(yield* runSandboxTestScript(definition, podcastTitleRef, host, execution)).toEqual({
					items: [{ entityId: "episode-1" }],
				});
				const nodes = ryotqlDocumentNodes(documents[0]?.queries["episodes"]);
				for (const slug of [
					"podcast",
					"podcast-episode",
					"podcast-to-podcast-episode",
					"podcast-1",
				]) {
					expect(nodes).toContainEqual(objectContaining({ value: slug, type: "literal" }));
				}
				expect(nodes).toContainEqual(
					objectContaining({
						operator: "eq",
						right: { value: "Pilot", type: "literal" },
						left: { field: "name", type: "column", tableAlias: "episode" },
					}),
				);
			}),
		testTimeout,
	);

	it.live(
		"returns a null entity for a missing or ambiguous match",
		() =>
			Effect.gen(function* () {
				const { host } = createHost([[], ["episode-2", "episode-3"]]);

				const missing = yield* runSandboxTestScript(definition, podcastTitleRef, host, execution);
				const ambiguous = yield* runSandboxTestScript(definition, podcastTitleRef, host, execution);
				expect([missing, ambiguous]).toEqual([
					{ items: [{ entityId: null }] },
					{ items: [{ entityId: null }] },
				]);
			}),
		testTimeout,
	);

	it.live(
		"builds a relational show season query",
		() =>
			Effect.gen(function* () {
				const { host, documents } = createHost([["season-2"]]);

				expect(yield* runSandboxTestScript(definition, seasonRef, host, execution)).toEqual({
					items: [{ entityId: "season-2" }],
				});
				const query = documents[0]?.queries["episodes"];
				expect(query).toMatchObject({
					from: { table: "entity", alias: "episode" },
					output: { type: "rows", pagination: { limit: 2 } },
				});
				for (const alias of ["showSeason", "show"]) {
					expect(ryotqlDocumentNodes(query)).toContainEqual(objectContaining({ alias }));
				}
			}),
		testTimeout,
	);

	it.live(
		"emits documents accepted by the RyotQL contract",
		() =>
			Effect.gen(function* () {
				const { host, documents } = createHost([[], []]);

				yield* runSandboxTestScript(definition, showRef, host, execution);
				yield* runSandboxTestScript(definition, podcastRef, host, execution);
				for (const document of documents) {
					expect(Schema.is(RyotQLDocument)(document)).toBe(true);
				}
			}),
		testTimeout,
	);

	it.live(
		"fails without reading when a reference lacks a field its kind needs",
		() =>
			Effect.gen(function* () {
				const { host, documents } = createHost([]);
				for (const [reference, field] of [
					[{ kind: "show", seasonNumber: 2, parentEntityId: "show-1" }, "episodeNumber"],
					[{ kind: "show", episodeNumber: 3, parentEntityId: "show-1" }, "seasonNumber"],
					[{ kind: "show-season", parentEntityId: "show-1" }, "seasonNumber"],
					[{ kind: "podcast", parentEntityId: "podcast-1" }, "episodeNumber"],
					[{ kind: "podcast-title", parentEntityId: "podcast-1" }, "episodeTitle"],
				] as const) {
					const error = yield* Effect.flip(
						runSandboxTestScript(definition, reference, host, execution),
					);
					expect(error).toMatchObject({
						_tag: "MediaSandboxError",
						message: `A ${reference.kind} reference requires ${field}`,
					});
				}
				expect(documents).toHaveLength(0);
			}),
		testTimeout,
	);
});
