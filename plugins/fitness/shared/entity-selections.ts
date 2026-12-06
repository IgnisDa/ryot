import { Schema } from "@ryot-app/plugin-kit/effect";
import {
	castNumber,
	column,
	jsonPath,
	propertyDate,
	selectedField,
} from "@ryot-app/plugin-kit/ryotql";

type Table = Parameters<typeof column>[0];

export const projectionProperty = (source: Table, path: string) =>
	jsonPath(column(source, "projection"), path);

export const projectionNumber = (source: Table, path: string) =>
	castNumber(projectionProperty(source, path));

export const workoutDatesSelection = (entity: Table) => ({
	endedAt: selectedField(propertyDate(entity, "endedAt"), Schema.NullOr(Schema.String)),
	startedAt: selectedField(propertyDate(entity, "startedAt"), Schema.NullOr(Schema.String)),
});
