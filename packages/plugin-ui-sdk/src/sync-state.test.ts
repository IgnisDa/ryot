import { describe, expect, it } from "bun:test";

import type { EnrichmentState, EntitySyncState } from "@ryot-io/contract/modules/entities/schemas";

import { fieldSyncState } from "./sync-state";

const sync = (
	population: EnrichmentState["state"],
	translation: EnrichmentState["state"] = "idle",
): EntitySyncState => ({
	populationStatus: { state: population, availability: "partial" },
	translationStatus: { state: translation, availability: "missing" },
});

describe("fieldSyncState", () => {
	it("reports a present value as ready whatever the population status", () => {
		expect(fieldSyncState("Example", sync("running"))).toBe("ready");
		expect(fieldSyncState({ type: "remote" }, sync("retrying"))).toBe("ready");
		expect(fieldSyncState(0, sync("idle"))).toBe("ready");
		expect(fieldSyncState(false, sync("succeeded"))).toBe("ready");
	});

	it("reports a missing value as pending only while population is pending", () => {
		expect(fieldSyncState(null, sync("queued"))).toBe("pending");
		expect(fieldSyncState(undefined, sync("running"))).toBe("pending");
		expect(fieldSyncState(null, sync("succeeded"))).toBe("absent");
		expect(
			fieldSyncState(undefined, {
				...sync("idle"),
				populationStatus: { state: "idle", availability: "missing" },
			}),
		).toBe("absent");
		expect(fieldSyncState(null, sync("cancelled"))).toBe("absent");
	});
});
