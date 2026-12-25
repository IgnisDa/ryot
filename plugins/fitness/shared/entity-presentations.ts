import type { Result } from "@ryot-io/plugin-kit/effect";
import { Schema } from "@ryot-io/plugin-kit/effect";
import {
	and,
	column,
	eq,
	latestEventField,
	literal,
	NullableNumber,
	property,
	propertyNumber,
	propertyText,
	selectedField,
	selectedRowsSource,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import { LocalAssetLocator, RemoteAssetLocator, S3AssetLocator } from "@ryot-io/plugin-kit/schema";

import { exerciseKindSchema } from "./exercise-kinds";
import { exercisePrimaryTargetInclude } from "./taxonomy-recipes";

type Table = Parameters<typeof column>[0];

const AssetLocator = Schema.Union([LocalAssetLocator, RemoteAssetLocator, S3AssetLocator]);

const latestMetricReading = (
	metric: Table,
	select: (reading: Table) => Parameters<typeof latestEventField>[1]["select"],
) => {
	const reading = table("event", "presentationReading");
	return latestEventField(reading, {
		select: select(reading),
		where: and(
			eq(column(reading, "entityId"), column(metric, "id")),
			eq(column(reading, "eventSchemaPluginId"), column(metric, "entitySchemaPluginId")),
			eq(column(reading, "eventSchemaSlug"), literal("measurement-reading")),
		),
	});
};

const fitnessEntitySelection = (slug: string, entity: Table) => {
	const isExercise = slug === "exercise";
	const isMetric = slug === "measurement-metric";
	return {
		presentationId: selectedField(column(entity, "id"), Schema.String),
		presentationName: selectedField(column(entity, "name"), Schema.String),
		presentationUnit: selectedField(
			isMetric ? propertyText(entity, "unit") : literal(null),
			Schema.NullOr(Schema.String),
		),
		presentationImage: selectedField(
			isExercise ? property(entity, "images", 0) : literal(null),
			Schema.NullOr(AssetLocator),
		),
		presentationKind: selectedField(
			isExercise ? propertyText(entity, "kind") : literal(null),
			Schema.NullOr(exerciseKindSchema),
		),
		presentationCreatedAt: selectedField(
			isExercise || isMetric ? literal(null) : column(entity, "createdAt"),
			Schema.NullOr(Schema.String),
		),
		presentationComment: selectedField(
			isExercise || isMetric ? literal(null) : propertyText(entity, "comment"),
			Schema.NullOr(Schema.String),
		),
	};
};

/** A fitness card as anyone may see it. */
export const fitnessEntityPresentationSource = (slug: string) => {
	const entity = table("entity", "entity");
	return selectedRowsSource(entity, { selection: fitnessEntitySelection(slug, entity) });
};

export const fitnessPresentationSource = (slug: string) => {
	const entity = table("entity", "entity");
	const latest = (select: Parameters<typeof latestMetricReading>[1]) =>
		slug === "measurement-metric" ? latestMetricReading(entity, select) : literal(null);
	return selectedRowsSource(entity, {
		selection: {
			...fitnessEntitySelection(slug, entity),
			presentationLatestValue: selectedField(
				latest((reading) => propertyNumber(reading, "value")),
				NullableNumber,
			),
			presentationLatestAt: selectedField(
				latest((reading) => column(reading, "occurredAt")),
				Schema.NullOr(Schema.String),
			),
		},
	});
};

export const exercisePresentationSource = () => {
	const entity = table("entity", "entity");
	return selectedRowsSource(entity, {
		selection: fitnessEntitySelection("exercise", entity),
		include: { muscles: exercisePrimaryTargetInclude(entity) },
	});
};

export type FitnessPresentationSourceData = SourceData<typeof fitnessPresentationSource>;

export type ExercisePresentationSourceData = SourceData<typeof exercisePresentationSource>;
export type FitnessEntityPresentationData = SourceData<typeof fitnessEntityPresentationSource>;
type SourceData<Source extends (...input: never) => { readonly decode: unknown }> =
	ReturnType<Source>["decode"] extends (row: unknown) => Result.Result<infer Data, unknown>
		? Data
		: never;
