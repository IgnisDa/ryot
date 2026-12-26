import { describe, expect, it } from "bun:test";

import { Effect } from "@ryot-io/plugin-kit/effect";

import { exerciseEquipmentCatalog, exerciseTargetCatalog } from "../../../../shared/taxonomy";
import { resolveTaxonomyEntry, searchTaxonomyCatalog } from "../../taxonomy";

describe("fitness taxonomy catalogs", () => {
	it("searches labels and IDs with pagination", () =>
		Effect.runPromise(
			Effect.gen(function* () {
				const targets = yield* searchTaxonomyCatalog(
					{ page: 2, query: "", pageSize: 5, restricted: false },
					exerciseTargetCatalog,
				);
				expect(targets).toEqual({
					details: { nextPage: 3, totalItems: 17 },
					items: [
						{ title: "Calves", externalId: "calves" },
						{ title: "Glutes", externalId: "glutes" },
						{ title: "Triceps", externalId: "triceps" },
						{ title: "Forearms", externalId: "forearms" },
						{ title: "Abductors", externalId: "abductors" },
					],
				});

				const equipment = yield* searchTaxonomyCatalog(
					{ page: 1, pageSize: 10, query: "BALL", restricted: false },
					exerciseEquipmentCatalog,
				);
				expect(equipment).toEqual({
					details: { totalItems: 2, nextPage: null },
					items: [
						{ title: "Exercise Ball", externalId: "exercise_ball" },
						{ title: "Medicine Ball", externalId: "medicine_ball" },
					],
				});
			}),
		));

	it("resolves only exact normalized names and canonical IDs", () =>
		Effect.runPromise(
			Effect.gen(function* () {
				const targetName = yield* resolveTaxonomyEntry(
					{ value: " LOWER BACK ", identifierType: "name" },
					exerciseTargetCatalog,
				);
				expect(targetName).toEqual({ externalId: "lower_back" });

				const targetId = yield* resolveTaxonomyEntry(
					{ value: "LOWER BACK", identifierType: "external-id" },
					exerciseTargetCatalog,
				);
				expect(targetId).toEqual({ externalId: "lower_back" });

				const equipmentName = yield* resolveTaxonomyEntry(
					{ value: "ez curl bar", identifierType: "name" },
					exerciseEquipmentCatalog,
				);
				expect(equipmentName).toEqual({ externalId: "ez_curl_bar" });

				const partial = yield* resolveTaxonomyEntry(
					{ value: "lower", identifierType: "name" },
					exerciseTargetCatalog,
				);
				expect(partial).toEqual({ externalId: null });
			}),
		));
});
