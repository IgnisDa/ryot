import { expect } from "bun:test";

import { stampRyotQLDocument } from "@ryot-io/contract/modules/ryotql/authored";
import { PluginRevisionId } from "@ryot-io/contract/schema/brands";
import { RyotQLService } from "@ryot-io/kernel-backend/modules/ryotql/service";
import { DatabaseSession } from "@ryot-io/kernel-backend/platform/db/session";
import * as tables from "@ryot-io/kernel-backend/schema/tables/combined";
import { foldSubjectRows } from "@ryot-io/plugin-kit/ryotql";
import type { Recipe } from "@ryot-io/plugin-kit/ryotql";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, Layer, Result } from "effect";

import {
	insertEntities,
	insertEvents,
	libraryId,
	mediaDatabaseLayer,
	mediaPluginId,
} from "../../tests/media-database";
import { mediaFoldEventsRecipe, mediaFoldLatestEpisodeCompletionRecipe } from "./recipes";

const at = (hour: number) => new Date(Date.UTC(2026, 0, 1, hour));

const seed = Effect.gen(function* () {
	yield* insertEntities([
		{ id: "show", slug: "show" },
		{ slug: "show", id: "other-show" },
		{ id: "episode", slug: "show-episode" },
		{ id: "podcast", slug: "podcast" },
		{ id: "podcast-e1", slug: "podcast-episode" },
		{ id: "podcast-e2", slug: "podcast-episode" },
	]);
	yield* insertEvents([
		{ slug: "progress", entityId: "show", occurredAt: at(1), id: "show-progress" },
		{
			slug: "complete",
			occurredAt: at(2),
			entityId: "episode",
			id: "episode-complete",
			sessionEntityId: "show",
		},
		{ slug: "progress", occurredAt: at(3), id: "episode-alone", entityId: "episode" },
		{
			slug: "review",
			entityId: "show",
			occurredAt: at(4),
			id: "show-in-other-session",
			sessionEntityId: "other-show",
		},
		{
			slug: "progress",
			entityId: "show",
			occurredAt: at(5),
			id: "show-in-library-session",
			sessionEntityId: libraryId("owner"),
		},
		{ slug: "seen", id: "show-seen", entityId: "show", occurredAt: at(6) },
		...["podcast-a", "podcast-B", "podcast-b"].map((id) => ({
			id,
			slug: "complete",
			occurredAt: at(2),
			entityId: "podcast-e1",
			sessionEntityId: "podcast",
		})),
		{
			slug: "progress",
			occurredAt: at(3),
			entityId: "podcast-e2",
			id: "podcast-progress",
			sessionEntityId: "podcast",
		},
		{
			slug: "complete",
			occurredAt: at(4),
			entityId: "podcast",
			id: "podcast-complete",
			sessionEntityId: "podcast",
		},
	]);
	const session = yield* DatabaseSession;
	yield* session.run((db) =>
		db
			.insert(tables.derivedValue)
			.values({
				kind: "event",
				userId: "owner",
				pluginId: mediaPluginId,
				subjectEntityId: "show",
				targetId: "show-progress",
				value: { contribution: {}, completion: { revision: 0, silent: true, subject: "show" } },
			}),
	);
});

const ids = (
	argumentsValue: Omit<Recipe.Arguments<typeof mediaFoldEventsRecipe>, "subjectEntityIds">,
) =>
	read({ ...argumentsValue, subjectEntityIds: ["show"] }).pipe(
		Effect.map((events) => events.map(({ id }) => id)),
	);

const execute = Effect.fnUntraced(function* (
	recipe: typeof mediaFoldEventsRecipe | typeof mediaFoldLatestEpisodeCompletionRecipe,
	argumentsValue: Recipe.Arguments<typeof recipe>,
) {
	const service = yield* RyotQLService;
	return yield* service.executeForUser(
		"owner",
		null,
		"plugin",
		{
			arguments: argumentsValue,
			source: { kind: "inline", document: stampRyotQLDocument("media", recipe.document) },
		},
		"internal",
		"standard",
		{ pluginId: mediaPluginId, pluginRevisionId: PluginRevisionId.make("media-revision") },
	);
});

const read = (argumentsValue: Recipe.Arguments<typeof mediaFoldEventsRecipe>) =>
	execute(mediaFoldEventsRecipe, argumentsValue).pipe(
		Effect.map((response) => Result.getOrThrow(mediaFoldEventsRecipe.decode(response)).items),
	);

const latestCompletion = (excluded?: ReadonlyArray<string>) =>
	execute(mediaFoldLatestEpisodeCompletionRecipe, {
		subjectEntityId: "podcast",
		...(excluded === undefined ? {} : { excluded }),
	}).pipe(
		Effect.map(
			(response) => Result.getOrThrow(mediaFoldLatestEpisodeCompletionRecipe.decode(response))?.id,
		),
	);

const subjectEvents = (subjectEntityIds: ReadonlyArray<string>) =>
	read({ subjectEntityIds }).pipe(
		Effect.map((events) =>
			Object.fromEntries(
				[...foldSubjectRows(subjectEntityIds, events)].map(([subject, rows]) => [
					subject,
					rows.map(({ id }) => id),
				]),
			),
		),
	);

layer(Layer.effectDiscard(seed).pipe(Layer.provideMerge(mediaDatabaseLayer("media_fold_events"))))(
	(test) => {
		test.effect(
			"reads a subject's fold events as the kernel routes them, with ISO timestamps and the completion each projection records",
			() =>
				Effect.gen(function* () {
					const events = yield* read({ subjectEntityIds: ["show"] });
					expect(events.map(({ id }) => id)).toEqual<unknown>([
						"episode-complete",
						"show-in-library-session",
						"show-progress",
					]);
					expect(events.find(({ id }) => id === "episode-complete")).toMatchObject({
						completion: null,
						entityId: "episode",
						sessionEntityId: "show",
						entitySchemaSlug: "show-episode",
						occurredAt: "2026-01-01T02:00:00.000Z",
					});
					expect(events.find(({ id }) => id === "show-progress")?.completion).toEqual({
						revision: 0,
						silent: true,
						subject: "show",
					});
					expect(
						(yield* read({ subjectEntityIds: ["other-show"] })).map(({ id }) => id),
					).toEqual<unknown>(["show-in-other-session"]);
				}),
		);

		test.effect("groups one read over several subjects as reading each subject alone", () =>
			Effect.gen(function* () {
				const subjects = ["episode", "other-show", "show"];
				expect(yield* subjectEvents(subjects)).toEqual<unknown>({
					...(yield* subjectEvents(["episode"])),
					...(yield* subjectEvents(["other-show"])),
					...(yield* subjectEvents(["show"])),
				});
				expect(yield* subjectEvents(subjects)).toEqual<unknown>({
					episode: ["episode-alone"],
					"other-show": ["show-in-other-session"],
					show: ["episode-complete", "show-in-library-session", "show-progress"],
				});
				expect(yield* subjectEvents(["show", libraryId("owner")])).toEqual<unknown>({
					[libraryId("owner")]: ["show-in-library-session"],
					show: ["episode-complete", "show-in-library-session", "show-progress"],
				});
			}),
		);

		test.effect("reads the last episode completion in history order", () =>
			Effect.gen(function* () {
				expect(yield* latestCompletion()).toBe<unknown>("podcast-b");
				expect(yield* latestCompletion(["podcast-b"])).toBe<unknown>("podcast-a");
				expect(yield* latestCompletion(["podcast-a", "podcast-b"])).toBe<unknown>("podcast-B");
				expect(yield* latestCompletion(["podcast-a", "podcast-b", "podcast-B"])).toBeUndefined();
			}),
		);

		test.effect("narrows the subject's events by each set parameter", () =>
			Effect.gen(function* () {
				expect(yield* ids({ entityId: "episode" })).toEqual<unknown>(["episode-complete"]);
				expect(yield* ids({ slugs: ["progress"] })).toEqual<unknown>([
					"show-in-library-session",
					"show-progress",
				]);
				expect(
					yield* ids({ from: at(2).toISOString(), until: at(5).toISOString() }),
				).toEqual<unknown>(["episode-complete", "show-in-library-session"]);
				expect(yield* ids({ excluded: ["show-progress"] })).toEqual<unknown>([
					"episode-complete",
					"show-in-library-session",
				]);
			}),
		);
	},
);
