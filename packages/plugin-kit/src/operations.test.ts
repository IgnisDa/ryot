import { describe, expect, it } from "bun:test";

import { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { Effect, Schema } from "effect";

import {
	defineOperationContract,
	invokeOperationContract,
	operationJsonSchemaDocument,
} from "./operations";

const contract = defineOperationContract({
	operationSlug: "resolve-subparts",
	packageId: PluginPackageId.make("ryot/fixture"),
	input: Schema.Struct({ count: Schema.FiniteFromString, label: Schema.optional(Schema.String) }),
	output: Schema.Struct({
		entityId: Schema.String,
		count: Schema.FiniteFromString,
		label: Schema.optional(Schema.String),
	}),
});

describe("invokeOperationContract", () => {
	it("encodes the input, forwards the request, and decodes the transport result", () => {
		const request: { payload: unknown; operationSlug: string; packageId: PluginPackageId }[] = [];
		const result = Effect.runSync(
			invokeOperationContract(contract, { count: 3, label: undefined }, (incoming) => {
				request.push(incoming);
				return Effect.succeed({ count: "4", label: null, entityId: "entity-1" });
			}),
		);

		expect(request).toEqual<unknown>([
			{
				packageId: "ryot/fixture",
				operationSlug: "resolve-subparts",
				payload: { count: "3", label: null },
			},
		]);
		expect(result).toEqual({ count: 4, label: undefined, entityId: "entity-1" });
	});

	it("propagates input schema failures without invoking transport", () => {
		let invoked = false;

		expect(() =>
			Effect.runSync(
				invokeOperationContract(contract, { count: Number.NaN }, () => {
					invoked = true;
					return Effect.succeed({ count: "4", entityId: "entity-1" });
				}),
			),
		).toThrow();
		expect(invoked).toBe(false);
	});

	it("fails when the transport result does not match the output schema", () => {
		expect(() =>
			Effect.runSync(
				invokeOperationContract(contract, { count: 1 }, () => Effect.succeed({ entityId: 42 })),
			),
		).toThrow();
	});
});

describe("operationJsonSchemaDocument", () => {
	it("publishes structural constraints while runtime checks remain authoritative", () => {
		const input = Schema.Struct({
			end: Schema.Int,
			start: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
		}).check(Schema.makeFilter((value) => value.end >= value.start));
		expect(operationJsonSchemaDocument(input)).toMatchObject({
			type: "object",
			required: ["end", "start"],
			$schema: "https://json-schema.org/draft/2020-12/schema",
			properties: { end: { type: "integer" }, start: { minimum: 0, type: "integer" } },
		});
		expect(Schema.decodeResult(input)({ end: 1, start: 2 })._tag).toBe("Failure");
	});

	it("rejects opaque nested schemas instead of silently publishing an unconstrained input", () => {
		const opaque = Schema.declare<Date>((value) => value instanceof Date);
		expect(() => operationJsonSchemaDocument(Schema.Struct({ callback: opaque }))).toThrow(
			"Operation schema has no JSON representation: Declaration",
		);
		expect(() => operationJsonSchemaDocument(Schema.Struct({ count: Schema.BigInt }))).toThrow(
			"Operation schema has no JSON representation: BigInt",
		);
		expect(() => operationJsonSchemaDocument(Schema.Struct({ value: Schema.Literal(1n) }))).toThrow(
			"Operation schema has a non-JSON literal",
		);
	});

	it("supports JSON values and omitted optional values but rejects required undefined values", () => {
		expect(operationJsonSchemaDocument(Schema.Record(Schema.String, Schema.Json))).toMatchObject({
			type: "object",
		});
		expect(() =>
			operationJsonSchemaDocument(
				Schema.Struct({ value: Schema.optional(Schema.UndefinedOr(Schema.String)) }),
			),
		).not.toThrow();
		expect(() => operationJsonSchemaDocument(Schema.Struct({ value: Schema.Undefined }))).toThrow(
			"Operation schema has no JSON representation: Undefined",
		);
	});

	it("describes the wire side of a transformed schema and retains referenced definitions", () => {
		const count = Schema.FiniteFromString.annotate({ identifier: "Count" });
		expect(operationJsonSchemaDocument(Schema.Struct({ count }))).toMatchObject({
			type: "object",
			$defs: { CountEncoded: { type: "string" } },
			properties: { count: { $ref: "#/$defs/CountEncoded" } },
		});
	});
});
