import { afterEach, describe, expect, it } from "bun:test";

import { bindRecipe } from "@ryot-io/ryotql-recipes/test-utils";

import { personRecipes } from "../../shared/person-recipes";
import {
	CREATOR_SUMMARY_INPUT,
	decodeCreatorSummary,
} from "../../tests/client/creator/summary-fixture";
import { testMediaCopy } from "../../tests/client/test-text";
import { personSummaryFacts } from "../entries/person/screen";
import { mediaSourceLinks } from "../media/summary-state";

const TODAY = "2026-09-14";

const personSummary = (overrides: Record<string, unknown> = {}) =>
	decodeCreatorSummary(
		bindRecipe(personRecipes.summaryRecipe({ reference: CREATOR_SUMMARY_INPUT.reference }), {
			entityId: CREATOR_SUMMARY_INPUT.entityId,
		}),
		{
			website: null,
			gender: "Male",
			deathDate: null,
			sourceUrl: null,
			birthDate: "1969-08-18",
			birthPlace: "Boston, Massachusetts, USA",
			...overrides,
		},
	);
afterEach(() => {
	document.body.innerHTML = "";
});

describe("person schema", () => {
	it("reports the age at death instead of a living age", () => {
		expect(
			personSummaryFacts(
				testMediaCopy,
				personSummary({ gender: null, birthPlace: null, deathDate: "2020-08-17" }),
				TODAY,
			),
		).toEqual([
			{ icon: "clock", label: "Born", suffix: undefined, value: "Aug 18, 1969" },
			{ icon: "clock", label: "Died", suffix: " (aged 50)", value: "Aug 17, 2020" },
		]);
	});

	it("counts a living age only once this year's birthday has passed, and never a negative one", () => {
		expect(
			personSummaryFacts(
				testMediaCopy,
				personSummary({ gender: null, birthPlace: null, birthDate: "1969-12-18" }),
				TODAY,
			),
		).toEqual([{ icon: "clock", label: "Born", suffix: " (age 56)", value: "Dec 18, 1969" }]);
		expect(
			personSummaryFacts(
				testMediaCopy,
				personSummary({ gender: null, birthPlace: null, birthDate: "2030-01-01" }),
				TODAY,
			),
		).toEqual([{ icon: "clock", label: "Born", suffix: undefined, value: "Jan 1, 2030" }]);
	});

	it("links only web addresses", () => {
		expect(
			mediaSourceLinks(
				testMediaCopy,
				personSummary({ website: "javascript:alert(1)", sourceUrl: "https://tmdb.test/edward" }),
			),
		).toEqual([{ label: "TMDB page", href: "https://tmdb.test/edward" }]);
	});

	it("drops unrecorded facts and omits the age for a date that is not a full ISO date", () => {
		expect(
			personSummaryFacts(
				testMediaCopy,
				personSummary({ gender: null, birthDate: null, birthPlace: null }),
				TODAY,
			),
		).toEqual([]);
		expect(
			personSummaryFacts(
				testMediaCopy,
				personSummary({ gender: null, birthPlace: null, birthDate: "1969" }),
				TODAY,
			),
		).toEqual([{ icon: "clock", label: "Born", value: "1969", suffix: undefined }]);
	});
});
