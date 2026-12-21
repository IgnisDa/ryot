import { expect, test } from "bun:test";

import { PluginId, PluginPackageId } from "@ryot-io/contract/schema/brands";

import { catalog, preparePluginPage } from "#/routes/-route-fixtures";

import { deviceOwner } from "./plugin-permissions";

test("only an installed dedicated renderer can use its device grants", () => {
	const { identity } = preparePluginPage({
		path: "/",
		search: "",
		kind: "plugin-route",
		packageId: PluginPackageId.make("test/plugin-1"),
	});
	const [owner] = identity.contributors;
	if (owner.kind !== "plugin" || identity.kind !== "plugin-page") {
		throw new Error("Expected a dedicated plugin page");
	}
	expect(deviceOwner(identity, catalog)).toBe(catalog[0]);
	expect(
		deviceOwner(
			{ ...identity, contributors: [owner, { ...owner, pluginId: PluginId.make("other") }] },
			catalog,
		),
	).toBeUndefined();
	expect(
		deviceOwner(
			{
				...identity,
				sourceHash: "home",
				kind: "kernel-home",
				rendererName: "Home",
				target: { kind: "home" },
			},
			catalog,
		),
	).toBeUndefined();
	expect(deviceOwner(identity, [{ ...catalog[0], installationId: "reinstalled" }])).toBeUndefined();
	expect(deviceOwner(identity, [{ ...catalog[0], contentHash: "updated" }])).toBeUndefined();
});
