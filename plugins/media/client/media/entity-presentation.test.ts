import { describe, expect, it } from "bun:test";

import { testFormatters } from "@ryot-io/kernel-messages/testing";
import type { EntityPresentationSource, EntityReference } from "@ryot-io/plugin-client-sdk/plugin";
import { Result } from "@ryot-io/plugin-kit/effect";

import { mediaPlugin } from "../../manifest/plugin";
import { mediaEntityPresentation } from "./entity-presentation";
import { mediaRowPresentation } from "./presentation";

const reference = (entityId: string): EntityReference => ({
	entityId,
	name: entityId,
	ownerPluginId: "media",
	entitySchemaSlug: "person",
	translationStatus: { state: "idle", availability: "none" },
	populationStatus: { state: "succeeded", availability: "complete" },
});

const source = (
	id: string,
	image: EntityPresentationSource["image"],
): EntityPresentationSource => ({
	id,
	image,
	note: null,
	year: null,
	rating: null,
	amount: null,
	birthDate: null,
	restriction: null,
	name: `Person ${id}`,
	schemaSlug: "person",
	translationStatus: { state: "idle", availability: "none" },
	populationStatus: { state: "succeeded", availability: "complete" },
	relatedPopulationStatus: { state: "succeeded", availability: "complete" },
});

describe("media entity presentation preparation", () => {
	it("decodes saved-view rows and shares one deduplicated managed asset batch", () => {
		const managed = { type: "s3", key: "portrait" } as const;
		const result = mediaRowPresentation.prepare({
			formatters: testFormatters,
			references: [reference("one"), reference("two")],
			sources: new Map([
				["one", source("one", managed)],
				["two", source("two", managed)],
			]),
		});

		expect(Result.getOrThrow(result)).toEqual<unknown>({
			one: {
				id: "one",
				note: null,
				year: null,
				rating: null,
				amount: null,
				image: managed,
				birthDate: null,
				restriction: null,
				name: "Person one",
				schemaSlug: "person",
				batchAssets: [managed],
				translationStatus: { state: "idle", availability: "none" },
				populationStatus: { state: "succeeded", availability: "complete" },
				relatedPopulationStatus: { state: "succeeded", availability: "complete" },
			},
			two: {
				id: "two",
				note: null,
				year: null,
				rating: null,
				amount: null,
				image: managed,
				birthDate: null,
				restriction: null,
				name: "Person two",
				schemaSlug: "person",
				batchAssets: [managed],
				translationStatus: { state: "idle", availability: "none" },
				populationStatus: { state: "succeeded", availability: "complete" },
				relatedPopulationStatus: { state: "succeeded", availability: "complete" },
			},
		});
	});

	it("fails the batch when a saved-view source is missing", () => {
		expect(
			mediaRowPresentation.prepare({
				sources: new Map(),
				formatters: testFormatters,
				references: [reference("missing")],
			})._tag,
		).toBe("Failure");
	});
});

it("prepares public cards for every media schema without private progress or ratings", () => {
	for (const schemaSlug of Object.keys(mediaPlugin.client.entities)) {
		const { rating: _rating, ...data } = source("one", { type: "local", key: "poster" });
		const result = Result.getOrThrow(
			mediaEntityPresentation("portrait", "grid").prepare({
				formatters: testFormatters,
				sources: new Map([["one", { ...data, schemaSlug }]]),
				references: [{ ...reference("one"), entitySchemaSlug: schemaSlug }],
			}),
		);
		expect(result["one"]).toMatchObject({
			id: "one",
			schemaSlug,
			image: { type: "local", key: "poster" },
		});
		expect(result["one"]).not.toHaveProperty("rating");
	}
});
