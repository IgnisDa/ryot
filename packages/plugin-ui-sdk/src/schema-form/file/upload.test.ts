import { describe, expect, it } from "bun:test";

import { isAllowedUploadFileName, normalizeUploadContentType } from "./upload";

describe("upload file extensions", () => {
	it("accepts allowed extensions regardless of case and surrounding space", () => {
		expect(isAllowedUploadFileName("  Sample-Export.ZIP  ", ["zip"])).toBe(true);
		expect(isAllowedUploadFileName("history.csv", ["gz", "csv"])).toBe(true);
		expect(isAllowedUploadFileName("archive.tar.gz", ["tar.gz"])).toBe(true);
	});
});

describe("upload content types", () => {
	it("canonicalizes ZIP aliases and generic browser values", () => {
		expect(normalizeUploadContentType("backup.zip", "application/x-zip-compressed")).toBe(
			"application/zip",
		);
		expect(normalizeUploadContentType("backup.ZIP", "application/x-zip")).toBe("application/zip");
		expect(normalizeUploadContentType("backup.zip", "application/octet-stream")).toBe(
			"application/zip",
		);
	});

	it("rejects arbitrary MIME and ZIP extension disagreements", () => {
		expect(normalizeUploadContentType("backup.zip", "text/csv")).toBeUndefined();
		expect(normalizeUploadContentType("history.csv", "application/zip")).toBeUndefined();
		expect(normalizeUploadContentType("history.json", "application/json; charset=utf-8")).toBe(
			"application/json",
		);
	});
});
