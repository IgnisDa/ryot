import { expect } from "bun:test";

import type { ManagedAssetLocator } from "@ryot-io/contract/modules/assets/schemas";
import type { PageDraft } from "@ryot-io/contract/modules/publishing/schemas";
import { EntityId } from "@ryot-io/contract/schema/brands";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { draftPhotos, draftReferences, remapDraft } from "./references";

const image = (key: string): ManagedAssetLocator => ({ key, type: "s3" });

const draft: PageDraft = {
	byline: true,
	accent: "default",
	cover: image("cover"),
	title: "old-collection",
	sections: [
		{
			id: "list",
			kind: "list",
			show: "table",
			keepUpdated: true,
			sort: "membership:old-field-asc",
			body: "Notes about old-collection",
			include: ["collection:old-collection/note", "cover"],
			source: { kind: "collection", id: EntityId.make("old-collection") },
		},
		{ id: "kept", kind: "photo", image: image("kept") },
		{ id: "lost", kind: "photo", image: image("lost") },
	],
};

it.effect("points a page at another account and leaves the owner's words alone", () =>
	Effect.gen(function* () {
		expect(draftReferences(draft).has("old-collection")).toBe(true);
		expect(draftPhotos(draft)).toEqual([image("cover"), image("kept"), image("lost")]);
		const mapped = yield* remapDraft(
			draft,
			new Map([["old-collection", "new-collection"]]),
			(locator) => ("key" in locator && locator.key === "kept" ? image("new") : null),
		);
		expect(mapped).toEqual({
			byline: true,
			accent: "default",
			title: "old-collection",
			sections: [
				{
					id: "list",
					kind: "list",
					show: "table",
					keepUpdated: true,
					sort: "membership:old-field-asc",
					body: "Notes about old-collection",
					include: ["collection:new-collection/note", "cover"],
					source: { kind: "collection", id: EntityId.make("new-collection") },
				},
				{ id: "kept", kind: "photo", image: image("new") },
			],
		});
	}),
);
