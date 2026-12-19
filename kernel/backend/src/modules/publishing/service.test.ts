import { expect, it } from "bun:test";

import type { PageDraft, PageSection } from "@ryot-io/contract/modules/publishing/schemas";
import { EntityId } from "@ryot-io/contract/schema/brands";

import { needsPro } from "./service";

const list = {
	id: "list",
	include: [],
	kind: "list",
	show: "gallery",
	keepUpdated: false,
	source: { kind: "collection", id: EntityId.make("collection") },
} satisfies PageSection;
const page = (sections: readonly PageSection[], rest: Partial<PageDraft> = {}): PageDraft => ({
	sections,
	byline: true,
	title: "Page",
	accent: "default",
	...rest,
});

it("lets Community share one list or item as it is", () => {
	expect(needsPro(page([{ ...list, limit: 10, sort: "name-asc", heading: "Favorites" }]))).toBe(
		false,
	);
	expect(
		needsPro(
			page([
				{
					id: "item",
					include: [],
					kind: "item",
					keepUpdated: false,
					entityId: EntityId.make("item"),
				},
			]),
		),
	).toBe(false);
});

it("asks for Pro once a page goes further", () => {
	expect(
		[
			page([list], { accent: "teal" }),
			page([list, { id: "text", kind: "text", body: "Hello" }]),
			page([{ id: "text", kind: "text", body: "Hello" }]),
			page([{ ...list, keepUpdated: true }]),
			page([{ ...list, filter: { value: 80, field: "rating", operator: "gte" } }]),
		].every(needsPro),
	).toBe(true);
});
