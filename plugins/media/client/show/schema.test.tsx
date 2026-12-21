import { afterEach, describe, expect, it } from "bun:test";

import { catalogMessage } from "../../shared/messages.generated";
import { decodeShowActivity } from "../../tests/client/show/activity-fixture";
import { showActivityCoverage } from "../entries/show/screen";

afterEach(() => {
	document.body.innerHTML = "";
});

describe("show schema", () => {
	it("maps every season to a coverage row and keeps specials out of the headline", () => {
		const coverage = showActivityCoverage(decodeShowActivity());

		expect(coverage.rows).toEqual([
			{
				total: 4,
				watched: 2,
				percent: 50,
				key: "season-1",
				label: catalogMessage("log.season", { season: 1 }),
			},
			{
				total: 2,
				watched: 0,
				percent: 0,
				key: "season-0",
				label: catalogMessage("log.season-specials"),
			},
		]);
		expect(coverage.headline).toEqual({ total: 4, watched: 2 });
	});
});
