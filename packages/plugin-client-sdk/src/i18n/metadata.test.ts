import { describe, expect, it } from "bun:test";

import type { Message } from "@ryot-io/i18n/message";
import { testKernelText, testText } from "@ryot-io/kernel-messages/testing";

import { joinMetadata } from "./metadata";

const t = (message: Message) => testText(testKernelText(message));

describe("joinMetadata", () => {
	it("separates every part with the catalog separator", () => {
		expect<string>(joinMetadata(t, ["2024", "2h 10m", "PG-13"])).toBe("2024 · 2h 10m · PG-13");
	});

	it("leaves a single part alone and renders nothing for no parts", () => {
		expect<string>(joinMetadata(t, ["2024"])).toBe("2024");
		expect<string>(joinMetadata(t, [])).toBe("");
	});
});
