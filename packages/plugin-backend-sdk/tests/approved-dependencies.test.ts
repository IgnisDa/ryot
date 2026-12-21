import { expect, test } from "bun:test";

import { parseCsvText } from "@ryot-io/plugin-backend-sdk/csv";

test("reads headed import files across line endings and trims cells", () => {
	expect(parseCsvText("name;rating\r\n First ; 5 \r\n\rSecond; 4", ";")).toEqual({
		headers: ["name", "rating"],
		rows: [
			{ rating: "5", name: "First" },
			{ rating: "4", name: "Second" },
		],
	});
	expect(parseCsvText("name,rating\nFirst,5")).toEqual({
		headers: ["name", "rating"],
		rows: [{ rating: "5", name: "First" }],
	});
	expect(parseCsvText("")).toEqual({ rows: [], headers: [] });
});
