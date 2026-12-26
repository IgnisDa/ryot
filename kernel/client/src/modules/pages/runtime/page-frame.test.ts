import { expect, test } from "bun:test";

import { PluginId, PluginPackageId, PluginRevisionId } from "@ryot-io/contract/schema/brands";

import { isReadOnlyFrame } from "./page-frame";

test("keeps plugin draft previews read-only and leaves installed screens writable", () => {
	expect(
		isReadOnlyFrame({
			path: "/",
			search: "",
			kind: "plugin-route",
			packageId: PluginPackageId.make("test/fixture"),
		}),
	).toBe(false);
	expect(
		isReadOnlyFrame({
			path: "/",
			draftRevision: 2,
			kind: "plugin-draft",
			pluginId: PluginId.make("fixture"),
			revisionId: PluginRevisionId.make("revision"),
		}),
	).toBe(true);
});
