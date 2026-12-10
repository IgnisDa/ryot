import { expect, test } from "bun:test";

import { pageFrameConstraint } from "./page-frame";

const page = {
	revision: 3,
	kind: "page",
	pageId: "page",
	writeAccess: true,
	authorityRevision: 2,
	definitionHash: "definition",
} as const;

test("constrains only authored page frames, keeping previews read-only", () => {
	expect(pageFrameConstraint({ ...page, stage: "draft" })).toEqual({ kind: "read-only" });
	expect(pageFrameConstraint({ ...page, stage: "published" })).toEqual({
		kind: "published",
		authority: { revision: 3, pageId: "page", authorityRevision: 2, definitionHash: "definition" },
	});
	expect(
		pageFrameConstraint({ kind: "plugin", exportName: "Home", pluginId: "fixture" }),
	).toBeUndefined();
});
