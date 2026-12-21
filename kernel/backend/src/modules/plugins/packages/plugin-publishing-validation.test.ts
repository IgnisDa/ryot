import { expect } from "bun:test";

import type { AuthoredBrowseField } from "@ryot-io/contract/modules/filters/browse";
import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { fixtureManifest } from "@ryot-io/contract/testing";
import { assert } from "@ryot-io/testing/assert";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Exit } from "effect";

import { validatePluginManifestReferences } from "./validation";

type Sections = NonNullable<PluginManifest["startingPoints"]>[string]["sections"];

const label = { key: "test.label" };

const manifest = ({
	point,
	fields,
}: {
	point?: Sections;
	fields?: readonly AuthoredBrowseField[];
}) => {
	const fixture = fixtureManifest();
	const [entity] = fixture.entitySchemas;
	assert(entity);
	return {
		...fixture,
		entitySchemas: [{ ...entity, ...(fields ? { browse: { fields } } : {}) }],
		...(point
			? {
					startingPoints: {
						start: { icon: "star", title: label, sections: point, description: label },
					},
				}
			: {}),
	};
};
const accepted = (value: PluginManifest) =>
	Effect.map(Effect.exit(validatePluginManifestReferences(value)), Exit.isSuccess);

it.effect("rejects starting points that name something the plugin does not have", () =>
	Effect.gen(function* () {
		expect(
			yield* accepted(manifest({ point: [{ kind: "item", entitySchemaSlug: "fixture-entity" }] })),
		).toBe(true);
		for (const section of [
			{ kind: "item", entitySchemaSlug: "missing" },
			{ kind: "list", view: "missing" },
			{ kind: "numbers", query: "missing" },
		] as const) {
			expect(yield* accepted(manifest({ point: [section] }))).toBe(false);
		}
	}),
);
