import { expect, it } from "bun:test";

import {
	fixtureManifest,
	fixturePluginIdentity,
	testPluginPackageId,
} from "@ryot-io/contract/testing";

import { validateSystemPluginDeployment } from "./system-set";

const systemPlugin = (id: string) => {
	const packageId = testPluginPackageId();
	const manifest = fixtureManifest(packageId);
	return { ...fixturePluginIdentity("fixture", packageId), id, manifest };
};

it("rejects two active system records claiming the same package identity", () => {
	const first = systemPlugin("a");
	expect(() => validateSystemPluginDeployment([first, { ...first, id: "b" }])).toThrow(
		/Duplicate package identity/,
	);
});

it("rejects system plugins whose dependencies form a cycle", () => {
	const left = systemPlugin("a");
	const right = systemPlugin("b");
	const dependingOn = (plugin: typeof left, target: typeof left) => ({
		...plugin,
		manifest: {
			...plugin.manifest,
			dependencies: {
				next: { scope: "system" as const, packageId: target.manifest.metadata.packageId },
			},
		},
	});
	expect(() => validateSystemPluginDeployment([dependingOn(left, right), right])).not.toThrow();
	expect(() =>
		validateSystemPluginDeployment([dependingOn(left, right), dependingOn(right, left)]),
	).toThrow(/dependencies form a cycle/);
});
