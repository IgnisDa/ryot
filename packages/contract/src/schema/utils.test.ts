import { expect, test } from "bun:test";

import { Result, Schema } from "effect";

import { strictStruct } from "./utils";

const Message = strictStruct({
	type: Schema.Literal("theme"),
	inner: strictStruct({ mode: Schema.String }),
});

test("strictStruct rejects excess properties unless the decoder asks to ignore them", () => {
	const input = { added: 1, type: "theme", inner: { added: 2, mode: "dark" } };
	expect(Result.isFailure(Schema.decodeUnknownResult(Message)(input))).toBe(true);
	expect(Schema.decodeUnknownResult(Message, { onExcessProperty: "ignore" })(input)).toEqual(
		Result.succeed({ type: "theme", inner: { mode: "dark" } }),
	);
	expect(
		Result.isFailure(
			Schema.decodeUnknownResult(Message, { onExcessProperty: "ignore" })({
				type: "theme",
				inner: { mode: 1 },
			}),
		),
	).toBe(true);
});
