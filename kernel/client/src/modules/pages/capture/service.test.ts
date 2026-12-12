import { expect, test } from "bun:test";

import { fitLongEdge } from "./service";

test("scales the longer edge down to the limit and keeps smaller images", () => {
	expect(fitLongEdge(3200, 1800, 1600)).toEqual({ width: 1600, height: 900 });
	expect(fitLongEdge(780, 3376, 1600)).toEqual({ width: 370, height: 1600 });
	expect(fitLongEdge(390, 844, 1600)).toEqual({ width: 390, height: 844 });
});
