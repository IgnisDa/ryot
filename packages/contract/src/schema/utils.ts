import { Result, Schema } from "effect";

const excessProperty = Schema.Never.annotate({ identifier: "no excess property" });

export const strictStruct = <Fields extends Schema.Struct.Fields>(
	fields: Fields,
): Schema.Struct<Fields> => {
	const declared = new Set(Object.keys(fields));
	const struct = Schema.Struct(fields);
	// A decoder that explicitly asks to ignore excess properties gets them ignored here too.
	const excessKey = Schema.String.check(
		Schema.makeFilter((key: string, _ast, options) =>
			declared.has(key) || options.onExcessProperty === "ignore" ? "declared property" : undefined,
		),
	);
	const strict = Schema.StructWithRest(struct, [Schema.Record(excessKey, excessProperty)]);
	return struct.rebuild(strict.ast);
};

export const IsoUtcString = Schema.String.pipe(
	Schema.check(
		Schema.makeFilter(
			(value) =>
				/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value) &&
				!Number.isNaN(Date.parse(value)),
		),
	),
);

const isHttpUrl = (value: string): true | string => {
	const url = Result.try(() => new URL(value.trim()));
	return Result.isSuccess(url) && ["http:", "https:"].includes(url.success.protocol)
		? true
		: "must be a valid http or https URL";
};

export const HttpUrl = Schema.String.pipe(Schema.check(Schema.makeFilter(isHttpUrl)));
