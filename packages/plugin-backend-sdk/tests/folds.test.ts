import { expect } from "bun:test";

import { defineManifest, defineScript } from "@ryot-app/plugin-backend-sdk/driver";
import { Effect, Schema } from "@ryot-app/plugin-backend-sdk/effect";
import {
	FoldInput,
	FoldOutput,
	type FoldRun,
	foldSubjects,
	readFoldSubjects,
} from "@ryot-app/plugin-backend-sdk/folds";
import { defineSandboxTestHost } from "@ryot-app/plugin-backend-sdk/testing";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

const manifest = defineManifest({ slug: "fold", name: "Fold", kind: "script" });

const Value = Schema.Struct({ folds: Schema.Int });

const loads: Array<FoldRun<typeof Value.Type>> = [];

const definition = defineScript({
	manifest,
	input: FoldInput,
	output: FoldOutput,
	run: foldSubjects({
		value: Value,
		load: (run) =>
			Effect.sync(() => {
				loads.push(run);
				return run.subjectEntityIds.length * 1000;
			}),
		update: ({ value, changes }, _host, loaded) =>
			Effect.succeed({
				events: [],
				changes: [],
				relationships: [],
				value: { folds: loaded + value.folds + 100 + changes.length },
			}),
		replay: ({ value, absorbed }, _host, loaded) =>
			Effect.succeed({
				events: [],
				changes: [],
				relationships: [],
				value: {
					folds:
						loaded +
						(value?.folds ?? 0) +
						absorbed.reduce((sum, absorbedValue) => sum + absorbedValue.value.folds, 0),
				},
			}),
	}),
});

const run = (subjects: ReadonlyArray<(typeof FoldInput.Encoded)["subjects"][number]>) =>
	Schema.decodeEffect(FoldInput)({ subjects }).pipe(
		Effect.flatMap((input) => definition.run(input, defineSandboxTestHost(manifest, {}))),
	);

it.effect(
	"loads once for the run, then replays a subject without a value or changes and updates one with both, answering in order",
	() =>
		Effect.gen(function* () {
			loads.length = 0;
			const output = yield* run([
				{ value: null, changes: [], absorbed: [], subjectEntityId: "first" },
				{
					changes: null,
					value: { folds: 1 },
					subjectEntityId: "second",
					absorbed: [{ ids: {}, value: { folds: 2 } }],
				},
				{ changes: [], absorbed: [], value: { folds: 1 }, subjectEntityId: "third" },
			]);
			expect(
				output.subjects.map(({ value, subjectEntityId }) => ({ value, subjectEntityId })),
			).toEqual<unknown>([
				{ value: { folds: 3000 }, subjectEntityId: "first" },
				{ value: { folds: 3003 }, subjectEntityId: "second" },
				{ value: { folds: 3101 }, subjectEntityId: "third" },
			]);
			expect(loads).toEqual<unknown>([
				{
					subjectEntityIds: ["first", "second", "third"],
					replaying: [
						{ value: null, changes: [], absorbed: [], subjectEntityId: "first" },
						{
							changes: null,
							value: { folds: 1 },
							subjectEntityId: "second",
							absorbed: [{ ids: {}, value: { folds: 2 } }],
						},
					],
				},
			]);
		}),
	testTimeout,
);

it.effect(
	"fails a run whose stored or absorbed value does not decode",
	() =>
		Effect.gen(function* () {
			const stored = yield* Effect.exit(
				run([{ changes: [], absorbed: [], value: { folds: "one" }, subjectEntityId: "first" }]),
			);
			const absorbed = yield* Effect.exit(
				run([
					{
						value: null,
						changes: null,
						subjectEntityId: "first",
						absorbed: [{ ids: {}, value: { other: true } }],
					},
				]),
			);
			expect(stored._tag).toBe("Failure");
			expect(absorbed._tag).toBe("Failure");
		}),
	testTimeout,
);

it.effect(
	"reads together subjects whose rows share a page, and alone each with more than a page",
	() =>
		Effect.gen(function* () {
			const sizes = { none: 0, tiny: 10, small: 30, large: 90, heavy: 250, medium: 60 };
			const reads: Array<readonly [ReadonlyArray<string>, string | undefined]> = [];
			const rows = yield* readFoldSubjects({
				pageSize: 100,
				counts: Object.entries(sizes).map(([id, count]) => ({ id, count })),
				loadPage: (ids, after) =>
					Effect.sync(() => {
						reads.push([ids, after]);
						const items = Object.entries(sizes).flatMap(([id, size]) =>
							ids.includes(id)
								? Array.from({ length: size }, (_, row) => ({
										row,
										foldEntitySubject: id,
										foldSessionSubject: null,
									}))
								: [],
						);
						const start = Number(after ?? 0);
						const end = start + 100;
						const hasMore = end < items.length;
						return {
							items: items.slice(start, end),
							pageInfo: { hasMore, nextCursor: hasMore ? String(end) : null },
						};
					}),
			});
			expect(reads).toEqual([
				[["heavy"], undefined],
				[["heavy"], "100"],
				[["heavy"], "200"],
				[["large", "tiny"], undefined],
				[["medium", "small"], undefined],
			]);
			expect(Object.fromEntries([...rows].map(([id, read]) => [id, read.length]))).toEqual({
				tiny: 10,
				small: 30,
				large: 90,
				medium: 60,
				heavy: 250,
			});
			expect(rows.get("heavy")?.map(({ row }) => row)).toEqual(
				Array.from({ length: 250 }, (_, row) => row),
			);
		}),
	testTimeout,
);
