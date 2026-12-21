import { describe, expect, it } from "bun:test";

import { SANDBOX_LIMITS, SANDBOX_LOG_TRUNCATION_MARKER } from "../protocol/limits";
import { createLogCollector } from "./utilities";

describe("isolate runner diagnostics", () => {
	it("bounds console entries and appends one truncation marker", () => {
		const collector = createLogCollector({ ...SANDBOX_LIMITS.logs, entryCount: 2 });

		collector.console.log("first");
		collector.console.error("second");
		collector.console.warn("third");

		expect(collector.logs).toEqual(["first", SANDBOX_LOG_TRUNCATION_MARKER]);
	});

	it("truncates UTF-8 only at a complete character boundary", () => {
		const collector = createLogCollector({ entryBytes: 3, entryCount: 3, totalBytes: 64 });

		collector.console.log("éé");

		expect(collector.logs).toEqual(["é", SANDBOX_LOG_TRUNCATION_MARKER]);
	});
});
