import { describe, expect, test } from "bun:test";

import { jpegDimensions } from "./jpeg";
import { jpegOf } from "./jpeg.test-support";

describe("jpegDimensions", () => {
	test("reads the size of a baseline or progressive frame after other segments", () => {
		expect(jpegDimensions(jpegOf(1600, 900))).toEqual({ width: 1600, height: 900 });
		expect(jpegDimensions(jpegOf(390, 844, 0xc2))).toEqual({ width: 390, height: 844 });
	});

	test("refuses bytes that are not a JPEG declaring a size", () => {
		const jpeg = jpegOf(640, 480);
		expect(jpegDimensions(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]))).toBeNull();
		expect(jpegDimensions(jpeg.slice(0, 24))).toBeNull();
		expect(jpegDimensions(jpegOf(0, 480))).toBeNull();
		expect(jpegDimensions(new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0x00, 0x02]))).toBeNull();
		expect(jpegDimensions(new Uint8Array([0xff, 0xd8, 0x00, 0x00, 0x00, 0x00]))).toBeNull();
	});
});
