import { expect, it } from "bun:test";

import { foldRollupSlots } from "@ryot-app/contract/modules/events/folds";
import type { PluginFoldRollup } from "@ryot-app/contract/modules/plugins/manifest";

import { rollupSource } from "./rollups";

const declaration = {
	slug: "activity",
	dimensions: [
		{ name: "kind", type: "string" },
		{ type: "entity", name: "entityId" },
	],
	measures: [
		{ type: "number", name: "minutes" },
		{ type: "count", name: "sessions" },
	],
} as const satisfies PluginFoldRollup;

const slotOf = (expr: { readonly field: string }, prefix: string) =>
	Number(expr.field.slice(prefix.length)) - 1;

it("reads each name from the slot the kernel stores it in", () => {
	const source = rollupSource(declaration, "activity", { kind: "self" });
	const stored = foldRollupSlots(declaration, {
		bucket: { date: "2026-03-01" },
		measures: { minutes: 30, sessions: 2 },
		dimensions: { kind: "reading", entityId: "title" },
	});
	expect(stored.dimensions[slotOf(source.dimension("entityId"), "dimension")]).toBe("title");
	expect(stored.measures[slotOf(source.measure("sessions"), "measure")]).toBe(2);
	expect(stored).toMatchObject({ at: null, date: "2026-03-01" });
	expect(source.entity("entityId", "title").join).toMatchObject({
		type: "left",
		on: { right: source.dimension("entityId") },
	});
});
