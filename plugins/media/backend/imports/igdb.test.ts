import { describe, expect, it } from "bun:test";

import { catalogMessage } from "../../shared/messages.generated";
import { adaptIgdbCsv } from "./igdb";

const IGDB_HEADERS = "id,game";

describe("adaptIgdbCsv", () => {
	it("records malformed rows without stopping the rest of the file", () => {
		const csv = [IGDB_HEADERS, ",Broken Game", "99,Good Game"].join("\n");

		const result = adaptIgdbCsv(csv, { collection: "Backlog" });

		expect(result.failures).toEqual([
			{
				itemIndex: 0,
				sourceLabel: "Broken Game",
				detail: catalogMessage("import-failure.missing-value", { field: "id" }),
			},
		]);
		expect(result.entityGroups).toHaveLength(1);
		expect(result.entityGroups[0]?.collectionMemberships).toEqual([{ collectionName: "Backlog" }]);
	});
});
