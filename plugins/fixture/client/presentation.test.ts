import { expect, it } from "bun:test";

import { testFormatters } from "@ryot-io/kernel-messages/testing";
import { Result } from "@ryot-io/plugin-kit/effect";

import { prepareMovePresentations } from "./move-presentation";

const reference = (entityId: string, entitySchemaSlug: string) => ({
	entityId,
	name: entityId,
	entitySchemaSlug,
	ownerPluginId: "fixture",
	populationStatus: { state: "succeeded", availability: "complete" } as const,
	translationStatus: { state: "succeeded", availability: "complete" } as const,
});

it("prepares moves and rejects incomplete captured data", () => {
	const references = [reference("one", "move")];
	const result = Result.getOrThrow(
		prepareMovePresentations({
			references,
			formatters: testFormatters,
			sources: new Map([
				[
					"one",
					{
						presentationId: "one",
						presentationPower: 45,
						presentationType: "grass",
						presentationName: "Vine Whip",
						presentationDamageClass: "physical",
						presentationGeneration: "generation-i",
					},
				],
			]),
		}),
	);
	expect(result["one"]).toEqual({
		power: 45,
		type: "grass",
		name: "Vine Whip",
		damageClass: "physical",
		generation: "generation-i",
	});
	expect(
		Result.isFailure(
			prepareMovePresentations({ references, sources: new Map(), formatters: testFormatters }),
		),
	).toBe(true);
});
