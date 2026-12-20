import { expect, it } from "bun:test";

import {
	canonicalLanguageCode,
	canonicalLanguagePattern,
	languageCodeForIso6393,
	languageCodeFromName,
	languageName,
} from "./index";

it("normalizes provider codes and bibliographic aliases into one stored identity", () => {
	for (const [input, code, iso3] of [
		[" ENG ", "en", "eng"],
		["fre", "fr", "fra"],
		["yue", "yue", "yue"],
		["ja", "ja", "jpn"],
	] as const) {
		expect(canonicalLanguageCode(input)).toBe(code);
		expect(languageCodeForIso6393(input)).toBe(iso3);
		expect(new RegExp(canonicalLanguagePattern).test(code)).toBe(true);
	}
	expect(languageName("yue")).toBe("Yue Chinese");
	expect(languageCodeFromName("Yue Chinese")).toBe("yue");
	expect(canonicalLanguageCode("not-a-language")).toBeUndefined();
	expect(new RegExp(canonicalLanguagePattern).test("eng")).toBe(false);
	expect(languageCodeFromName("unknown value")).toBeUndefined();
});
