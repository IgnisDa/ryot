import { expect, test } from "bun:test";

import { PluginId, PluginPackageId, PluginRevisionId } from "@ryot-io/contract/schema/brands";

import { pageFrameConstraint } from "./page-frame";

const page = {
	revision: 3,
	kind: "page",
	pageId: "page",
	writeAccess: true,
	authorityRevision: 2,
	definitionHash: "definition",
} as const;
const route = {
	path: "/",
	search: "",
	kind: "plugin-route",
	packageId: PluginPackageId.make("test/fixture"),
} as const;
const plugin = { kind: "plugin", exportName: "Home", pluginId: "fixture" } as const;

test("constrains authored page frames and plugin drafts, keeping previews read-only", () => {
	expect(pageFrameConstraint({ target: route, renderer: { ...page, stage: "draft" } })).toEqual({
		kind: "read-only",
	});
	expect(pageFrameConstraint({ target: route, renderer: { ...page, stage: "published" } })).toEqual(
		{
			kind: "published",
			authority: {
				revision: 3,
				pageId: "page",
				authorityRevision: 2,
				definitionHash: "definition",
			},
		},
	);
	expect(pageFrameConstraint({ target: route, renderer: plugin })).toBeUndefined();
	expect(
		pageFrameConstraint({
			renderer: plugin,
			target: {
				path: "/",
				draftRevision: 2,
				kind: "plugin-draft",
				pluginId: PluginId.make("fixture"),
				revisionId: PluginRevisionId.make("revision"),
			},
		}),
	).toEqual({ kind: "read-only" });
});
