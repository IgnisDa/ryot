import { expect, it } from "bun:test";

import { testFormatters } from "@ryot-io/kernel-messages/testing";
import { Result } from "@ryot-io/plugin-kit/effect";

import { fitnessEntityCardPresentation, prepareFitnessPresentations } from "./entity-presentation";

const reference = (entityId: string, entitySchemaSlug: string) => ({
	entityId,
	name: entityId,
	entitySchemaSlug,
	ownerPluginId: "fitness",
	populationStatus: { state: "succeeded", availability: "complete" } as const,
	translationStatus: { state: "succeeded", availability: "complete" } as const,
});
const metric = {
	presentationKind: null,
	presentationUnit: "kg",
	presentationImage: null,
	presentationId: "metric",
	presentationComment: null,
	presentationName: "Weight",
	presentationCreatedAt: null,
};

it("renders public measurement cards without requiring private readings", () => {
	const references = [reference("metric", "measurement-metric")];
	const sources = new Map([["metric", metric]]);
	const data = Result.getOrThrow(
		fitnessEntityCardPresentation.prepare({ sources, references, formatters: testFormatters }),
	);
	expect(data["metric"]).toMatchObject({ unit: "kg", name: "Weight" });
	expect(
		Result.isFailure(
			prepareFitnessPresentations({ sources, references, formatters: testFormatters }),
		),
	).toBe(true);
	const owner = Result.getOrThrow(
		prepareFitnessPresentations({
			references,
			formatters: testFormatters,
			sources: new Map([
				[
					"metric",
					{
						...metric,
						presentationLatestValue: 73.6,
						presentationLatestAt: "2026-10-08T12:00:00.000Z",
					},
				],
			]),
		}),
	);
	expect(owner["metric"]).toMatchObject({ unit: "kg", latest: { value: 73.6, day: "Oct 8" } });
});
