import { describe, expect, it } from "bun:test";

import { testFormatters } from "@ryot-io/kernel-messages/testing";

import {
	decodeShowOverview,
	showCompanyRow,
	showPersonRow,
	showRecommendationRow,
} from "../../tests/client/show/overview-fixture";
import { testMediaText } from "../../tests/client/test-text";
import {
	mediaCreditRoleLine,
	mediaOverviewManagedAssets,
	mediaUnlinkedCredits,
	mediaUnlinkedRoleLabel,
} from "./overview-state";

describe("media overview state", () => {
	it("collects only the managed locators the overview renders", () => {
		const overview = decodeShowOverview({
			people: [{ ...showPersonRow, image: { type: "s3", key: "person-profile" } }],
			companies: [{ ...showCompanyRow, image: { type: "local", key: "company-logo" } }],
			recommendations: [
				{ ...showRecommendationRow, image: { type: "s3", key: "suggested-cover" } },
			],
		});

		expect(mediaOverviewManagedAssets(overview)).toEqual([
			{ type: "local", key: "company-logo" },
			{ type: "s3", key: "person-profile" },
			{ type: "s3", key: "suggested-cover" },
		]);
	});

	it("labels unlinked creators by their standard or source role and lists publishers as companies", () => {
		const unlinked = [
			{ name: "Ada", roleCode: "author" },
			{ name: "Penguin", roleCode: "publisher" },
			{ name: "Bea", role: "Translator" },
		] as const;
		expect(unlinked.map((creator) => mediaUnlinkedRoleLabel(testMediaText, creator))).toEqual([
			"Author",
			"Publisher",
			"Translator",
		]);
		expect(mediaUnlinkedCredits(unlinked)).toEqual({
			companies: [unlinked[1]],
			people: [unlinked[0], unlinked[2]],
		});
	});

	it("says once what a person did, in one line", () => {
		const copy = { text: testMediaText, formatters: testFormatters };
		const acted = {
			character: "Gabriel",
			departments: ["Acting"],
			roles: ["Executive Producer"],
			roleCodes: ["actor"] as const,
		};
		expect(mediaCreditRoleLine(copy, acted)).toBe("as Gabriel and Executive Producer");
		expect(mediaCreditRoleLine(copy, { roles: [], roleCodes: null, departments: ["Camera"] })).toBe(
			"Camera",
		);
		expect(
			mediaCreditRoleLine(
				copy,
				{ roles: [], departments: ["Production"], roleCodes: ["production_company"] },
				["production_company"],
			),
		).toBeUndefined();
	});
});
