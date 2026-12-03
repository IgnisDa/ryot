import {
	FOLD_LIMITS,
	FoldEventChange,
	FoldEventImage,
	FoldInput,
	FoldOutput,
	FoldRefresh,
	FoldResult,
	type FoldRollupBucket,
	type FoldRollupRow,
	FoldSubjectInput,
} from "@ryot-app/contract/modules/events/folds";
import type {
	PluginEntityFold,
	PluginFoldRollup,
} from "@ryot-app/contract/modules/plugins/manifest";
import { Effect, Schema } from "@ryot-app/plugin-backend-sdk/effect";
import { type FoldSubjectFields, foldSubjectRows } from "@ryot-app/ryotql-recipes/fold-events";

import { type PageInfo, readAllPages } from "./core/pages";
import type { ScriptHost } from "./core/script-host";
import type { SandboxManifest } from "./core/script-manifest";
import {
	type DefinitionIdentity,
	type GenericScriptDefinition,
	SANDBOX_SCRIPT_DEFINITION,
} from "./driver";

export {
	FoldInput,
	FoldOutput,
	FoldResult,
	FoldRefresh,
	FOLD_LIMITS,
	FoldEventImage,
	FoldEventChange,
	FoldSubjectInput,
};

export type FoldValueResult<Value> = Omit<FoldResult, "value"> & { readonly value: Value };

/** A fold run as `load` sees it: its subjects in input order, and those of them that replay. */
export type FoldRun<Value> = {
	readonly replaying: ReadonlyArray<ReplayedSubject<Value>>;
	readonly subjectEntityIds: ReadonlyArray<FoldSubjectInput["subjectEntityId"]>;
};

type FoldManifest = Extract<SandboxManifest, { readonly kind: "fold" }>;

type ReplayedSubject<Value> = FoldedSubject<Value> & { readonly value: null | Value };

type FoldedSubject<Value> = {
	readonly subjectEntityId: FoldSubjectInput["subjectEntityId"];
	readonly absorbed: ReadonlyArray<{
		readonly value: Value;
		readonly ids: FoldSubjectInput["absorbed"][number]["ids"];
	}>;
};

type FoldDeclaration = Pick<PluginEntityFold, "rollups"> & {
	/** The event schemas whose changes route to the subject's fold. */
	readonly events: PluginEntityFold["eventSchemaSlugs"];
	/** Each subject entity schema the fold folds, and the entity properties its subjects read. */
	readonly subject: Readonly<Record<string, PluginEntityFold["entityProperties"]>>;
};

/**
 * A fold. `subject`, `events` and `rollups` are what the build declares on each subject's entity
 * schema. `load` reads once, for the whole run, what its subjects' handlers share. `value` decodes
 * what each subject returned last time and the values it absorbed; one that does not decode fails the
 * run. A subject without a value, or whose changes are null, replays; any other updates from its
 * changes.
 */
export const defineFold = <Value extends Schema.Codec<unknown, unknown>, Loaded, E>(
	definition: DefinitionIdentity &
		FoldDeclaration & {
			readonly value: Value;
			readonly load: (run: FoldRun<Value["Type"]>, host: ScriptHost) => Effect.Effect<Loaded, E>;
			readonly replay: (
				subject: ReplayedSubject<Value["Type"]>,
				host: ScriptHost,
				loaded: Loaded,
			) => Effect.Effect<FoldValueResult<Value["Type"]>, E>;
			readonly update: (
				subject: FoldedSubject<Value["Type"]> & {
					readonly value: Value["Type"];
					readonly changes: ReadonlyArray<FoldEventChange>;
				},
				host: ScriptHost,
				loaded: Loaded,
			) => Effect.Effect<FoldValueResult<Value["Type"]>, E>;
		},
): DefinitionIdentity &
	FoldDeclaration &
	Omit<GenericScriptDefinition<FoldManifest, typeof FoldInput, typeof FoldOutput, never>, "run"> & {
		readonly run: (
			input: FoldInput,
			host: ScriptHost,
		) => Effect.Effect<FoldOutput, E | Schema.SchemaError>;
	} => {
	const codec = Schema.toCodecJson(definition.value);
	const decode = Schema.decodeUnknownEffect(codec);
	const encode = Schema.encodeEffect(codec);
	return {
		input: FoldInput,
		output: FoldOutput,
		slug: definition.slug,
		name: definition.name,
		events: definition.events,
		subject: definition.subject,
		definitionType: SANDBOX_SCRIPT_DEFINITION,
		manifest: { kind: "fold", slug: definition.slug, name: definition.name },
		...(definition.rollups === undefined ? {} : { rollups: definition.rollups }),
		run: (input, host) =>
			Effect.gen(function* () {
				const subjects = yield* Effect.forEach(
					input.subjects,
					({ value, changes, absorbed, subjectEntityId }) =>
						Effect.gen(function* () {
							return {
								changes,
								subjectEntityId,
								value: value === null ? null : yield* decode(value),
								absorbed: yield* Effect.forEach(absorbed, ({ ids, value: absorbedValue }) =>
									Effect.map(decode(absorbedValue), (decoded) => ({ ids, value: decoded })),
								),
							};
						}),
				);
				const loaded = yield* definition.load(
					{
						subjectEntityIds: subjects.map(({ subjectEntityId }) => subjectEntityId),
						replaying: subjects.filter(({ value, changes }) => value === null || changes === null),
					},
					host,
				);
				const folded = yield* Effect.forEach(subjects, ({ value, changes, ...subject }) =>
					Effect.gen(function* () {
						const result =
							value === null || changes === null
								? yield* definition.replay({ ...subject, value }, host, loaded)
								: yield* definition.update({ ...subject, value, changes }, host, loaded);
						return {
							...result,
							value: yield* encode(result.value),
							subjectEntityId: subject.subjectEntityId,
						};
					}),
				);
				return { subjects: folded };
			}),
	};
};

/**
 * The rows of a fold run's subjects, given how many each has. Subjects whose rows share a page are read
 * together, and one with more than a page is read alone, so reading a page scans no other page's rows.
 * A subject with no rows is not read.
 */
export const readFoldSubjects = <Row extends FoldSubjectFields, E, R>(input: {
	readonly pageSize: number;
	readonly counts: ReadonlyArray<{ readonly id: string; readonly count: number }>;
	readonly loadPage: (
		subjectEntityIds: ReadonlyArray<string>,
		after: string | undefined,
	) => Effect.Effect<{ readonly pageInfo: PageInfo; readonly items: ReadonlyArray<Row> }, E, R>;
}) =>
	Effect.gen(function* () {
		const groups: Array<{ rows: number; ids: Array<string> }> = [];
		const counted = input.counts.filter(({ count }) => count > 0);
		for (const { id, count } of counted.sort((left, right) => right.count - left.count)) {
			const group = groups.find(({ rows }) => rows + count <= input.pageSize);
			if (group) {
				group.rows += count;
				group.ids.push(id);
			} else {
				groups.push({ ids: [id], rows: count });
			}
		}
		const read = yield* Effect.forEach(groups, ({ ids }) =>
			Effect.map(
				readAllPages((after) => input.loadPage(ids, after)),
				(rows) => [...foldSubjectRows(ids, rows)],
			),
		);
		return new Map(read.flat());
	});

/**
 * Splits an incremental fold's change list: `retracted` holds what left the subject's history (deleted
 * events and the old side of updates), `added` what joined it, and `ids` every changed event.
 */
export const foldChangeImages = (changes: ReadonlyArray<FoldEventChange>) => ({
	added: changes.flatMap(({ after }) => (after ? [after] : [])),
	retracted: changes.flatMap(({ before }) => (before ? [before] : [])),
	ids: new Set<string>(
		changes.flatMap(({ after, before }) =>
			[before?.id, after?.id].flatMap((id) => (id === undefined ? [] : [id])),
		),
	),
});

/**
 * An event output's `rollups` entry for one row of `declaration`: each declared dimension and measure
 * by name, and the bucket that places the row on a reporting day.
 */
export const foldRollupRow = <const Declaration extends PluginFoldRollup>(
	declaration: Declaration,
	row: {
		readonly bucket: FoldRollupBucket;
		readonly measures: {
			readonly [Name in Declaration["measures"][number]["name"]]: null | number;
		};
		readonly dimensions: {
			readonly [Name in Declaration["dimensions"][number]["name"]]: null | string;
		};
	},
): Readonly<Record<string, FoldRollupRow>> => ({ [declaration.slug]: row });
