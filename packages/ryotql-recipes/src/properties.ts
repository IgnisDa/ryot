import type { ScalarExpression, TableReference } from "@ryot-app/contract/modules/ryotql/authored";
import {
	castBoolean,
	castDate,
	castJson,
	castNumber,
	castText,
	column,
	jsonPath,
} from "@ryot-app/ryotql";

type PropertyPath = Extract<ScalarExpression, { type: "jsonPath" }>["path"];

export const property = (source: TableReference, ...path: PropertyPath) =>
	jsonPath(column(source, "properties"), ...path);

export const propertyText = (source: TableReference, ...path: PropertyPath) =>
	castText(property(source, ...path));

export const propertyDate = (source: TableReference, ...path: PropertyPath) =>
	castDate(property(source, ...path));

export const propertyJson = (source: TableReference, ...path: PropertyPath) =>
	castJson(property(source, ...path));

export const propertyNumber = (source: TableReference, ...path: PropertyPath) =>
	castNumber(property(source, ...path));

export const propertyBoolean = (source: TableReference, ...path: PropertyPath) =>
	castBoolean(property(source, ...path));
