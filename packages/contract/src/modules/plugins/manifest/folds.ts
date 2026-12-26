import { Schema } from "effect";

import { strictStruct } from "../../../schema/utils";
import { FOLD_LIMITS } from "../../events/folds";
import { DeclaredDefinitionOwner } from "../references";
import { pluginManifestSlug } from "./primitives";

const reservedRollupNames = ["at", "day", "rollup", "rowKey", "pluginId", "subjectEntityId"];

const PluginFoldRollupName = Schema.String.pipe(
	Schema.check(
		Schema.makeFilter(
			(value) =>
				(/^[a-z][A-Za-z0-9]*$/.test(value) && !reservedRollupNames.includes(value)) ||
				`Expected a camelCase rollup field name other than ${reservedRollupNames.join(", ")}`,
		),
	),
);

/**
 * Rows a fold stores per subject and row key for aggregation. The order of `dimensions` and `measures`
 * fixes the stored slot of each name, so reordering them changes what stored rows mean.
 */
export const PluginFoldRollup = strictStruct({
	slug: pluginManifestSlug,
	dimensions: Schema.Array(
		strictStruct({ name: PluginFoldRollupName, type: Schema.Literals(["string", "entity"]) }),
	).check(Schema.isMaxLength(FOLD_LIMITS.rollupDimensions)),
	measures: Schema.Array(
		strictStruct({ name: PluginFoldRollupName, type: Schema.Literals(["number", "count"]) }),
	).check(Schema.isMinLength(1), Schema.isMaxLength(FOLD_LIMITS.rollupMeasures)),
}).pipe(
	Schema.check(
		Schema.makeFilter(
			({ measures, dimensions }) =>
				new Set([...dimensions, ...measures].map(({ name }) => name)).size ===
					dimensions.length + measures.length || "Expected distinct dimension and measure names",
		),
	),
);

export type PluginFoldRollup = Schema.Schema.Type<typeof PluginFoldRollup>;

const PluginFoldSubject = strictStruct({
	owner: DeclaredDefinitionOwner,
	entitySchemaSlug: pluginManifestSlug,
});

/**
 * A fold of one subject entity schema. `events` routes the owner-qualified event schemas' changes to
 * its subjects. `entityProperties` names the entity properties the fold reads: of its subjects, and of
 * the entities and sessions its events are on. A change to one replays the subjects that read it; any
 * other content change leaves their values as they are.
 */
export const PluginFold = strictStruct({
	subject: PluginFoldSubject,
	scriptSlug: Schema.NonEmptyString,
	events: Schema.NonEmptyArray(
		strictStruct({ owner: DeclaredDefinitionOwner, eventSchemaSlug: pluginManifestSlug }),
	),
	entityProperties: Schema.Array(
		strictStruct({
			owner: DeclaredDefinitionOwner,
			entitySchemaSlug: pluginManifestSlug,
			properties: Schema.NonEmptyArray(Schema.NonEmptyString),
		}),
	),
	rollups: Schema.optional(
		Schema.Array(PluginFoldRollup).check(
			Schema.isMaxLength(FOLD_LIMITS.rollups),
			Schema.makeFilter(
				(rollups) =>
					new Set(rollups.map(({ slug }) => slug)).size === rollups.length ||
					"Expected distinct rollup slugs",
			),
		),
	),
});

export type PluginFold = Schema.Schema.Type<typeof PluginFold>;

/** What a fold definition declares; the build writes one `folds` entry per subject. */
export const PluginFoldDeclaration = strictStruct({
	events: PluginFold.fields.events,
	rollups: PluginFold.fields.rollups,
	subjects: Schema.NonEmptyArray(
		strictStruct({
			...PluginFoldSubject.fields,
			entityProperties: PluginFold.fields.entityProperties,
		}),
	),
});

export type PluginFoldDeclaration = Schema.Schema.Type<typeof PluginFoldDeclaration>;
