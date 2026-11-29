import { expect, test } from "bun:test";

import { load } from "@ryot-app/plugin-backend-sdk/cheerio";
import { parseCsvText } from "@ryot-app/plugin-backend-sdk/csv";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { XMLParser } from "@ryot-app/plugin-backend-sdk/fast-xml-parser";
import { gunzipSync, gzipSync, strFromU8 } from "@ryot-app/plugin-backend-sdk/fflate";
import { parse } from "@ryot-app/plugin-backend-sdk/papaparse";

test("approved non-network dependencies remain local transformations", () => {
	const encoded = new TextEncoder().encode("local");

	expect(Effect.runSync(Effect.succeed("local"))).toBe("local");
	expect(load("<main>local</main>")("main").text()).toBe("local");
	const compressed = gzipSync(encoded);
	expect(strFromU8(gunzipSync(compressed))).toBe("local");
	expect(Array.from(compressed.slice(4, 8))).toEqual([0, 0, 0, 0]);
	expect(Array.from(gzipSync(encoded, { mtime: 42_000 }).slice(4, 8))).toEqual([42, 0, 0, 0]);
	expect(parse("name\nlocal", { header: true }).data).toEqual([{ name: "local" }]);
	expect(new XMLParser().parse("<main>local</main>")).toEqual({ main: "local" });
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
