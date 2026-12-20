import { expect, test } from "bun:test";

import { parseCsvText } from "@ryot-io/plugin-backend-sdk/csv";
import { gzipSync } from "@ryot-io/plugin-backend-sdk/fflate";

test("writes a stable gzip timestamp unless the caller supplies one", () => {
	const encoded = new TextEncoder().encode("local");

	const compressed = gzipSync(encoded);
	expect(Array.from(compressed.slice(4, 8))).toEqual([0, 0, 0, 0]);
	expect(Array.from(gzipSync(encoded, { mtime: 42_000 }).slice(4, 8))).toEqual([42, 0, 0, 0]);
});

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
