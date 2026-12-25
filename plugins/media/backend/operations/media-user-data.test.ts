import { describe, expect } from "bun:test";

import { defineSandboxTestHost, runSandboxTestScript } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { bindTestRequest } from "@ryot-io/ryotql-recipes/test-utils";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import type { MediaUserDataAction } from "../../shared/media-user-data-operations";
import { catalogMessage } from "../../shared/messages.generated";
import { execution } from "../../tests/backend/automations/automation-test-utils";
import { holdsLiteral } from "../../tests/ryotql-test-utils";
import definition from "./media-user-data.sandbox";

const { manifest } = definition;

const submittedAt = "2026-10-27T09:00:00.000Z";
const submissionId = "submission-1";

/** The parts each title or season holds, by the ID a read asks for. */
const run = (
	input: MediaUserDataAction,
	parts: Readonly<
		Record<string, ReadonlyArray<{ readonly entityId: string; readonly entitySchemaSlug: string }>>
	> = {},
) =>
	runSandboxTestScript(
		definition,
		{ ...input, submittedAt, submissionId },
		defineSandboxTestHost(manifest, {
			executeRyotql: (request) =>
				Effect.sync(() => {
					const document = bindTestRequest(request);
					return {
						data: {
							parts: {
								type: "rows",
								pageInfo: { limit: 100, hasMore: false, nextCursor: null },
								items: Object.entries(parts).flatMap(([id, items]) =>
									holdsLiteral(document, id) ? items : [],
								),
							},
						},
					};
				}),
		}),
		execution,
	);

describe("media user data operation", () => {
	it.live(
		"merges one media graph",
		() =>
			Effect.gen(function* () {
				expect(
					yield* run({
						action: "merge",
						mergeFrom: "source-1",
						mergeInto: "target-1",
						entitySchemaSlug: "show",
					}),
				).toEqual<unknown>({
					output: {},
					changes: {
						entities: {
							merges: [{ mergeFrom: "source-1", mergeInto: "target-1", entitySchemaSlug: "show" }],
						},
					},
				});
			}),
		testTimeout,
	);

	it.live(
		"deletes a show together with its seasons and episodes",
		() =>
			Effect.gen(function* () {
				const season = { entityId: "season-1", entitySchemaSlug: "show-season" };
				const episode = { entityId: "episode-1", entitySchemaSlug: "show-episode" };
				const result = yield* run(
					{ action: "delete", entityId: "show-1", entitySchemaSlug: "show" },
					{ "show-1": [season], "season-1": [episode] },
				);
				expect(result.changes).toEqual<unknown>({
					entities: {
						deletes: [{ entityId: "show-1", entitySchemaSlug: "show" }, season, episode],
					},
				});
			}),
		testTimeout,
	);

	it.live(
		"refuses a title with more parts than one delete can take, rather than leaving some behind",
		() =>
			Effect.gen(function* () {
				const result = yield* Effect.result(
					run(
						{ action: "delete", entityId: "podcast-1", entitySchemaSlug: "podcast" },
						{
							"podcast-1": Array.from({ length: 100 }, (_, index) => ({
								entityId: `episode-${index}`,
								entitySchemaSlug: "podcast-episode",
							})),
						},
					),
				);
				expect(result).toMatchObject({
					_tag: "Failure",
					failure: { reason: catalogMessage("rejection.title.too-many-parts") },
				});
			}),
		testTimeout,
	);
});
