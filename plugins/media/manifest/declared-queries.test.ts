import { expect, it } from "bun:test";

import { validateDefinitionSet } from "@ryot-app/definitions/definition-set";
import { kernelDefinitionSource } from "@ryot-app/definitions/kernel-definitions";
import { declareFolds } from "@ryot-app/definitions/plugin-folds";
import { fitnessPlugin } from "@ryot-app/fitness-plugin";
import { fixturePlugin } from "@ryot-app/fixture-plugin";

import mediaHistoryFold from "../backend/media-fold.sandbox";
import { mediaPlugin } from "./plugin";

const declared = <
	const Manifest extends { readonly entitySchemas: ReadonlyArray<{ slug: string }> },
>(
	manifest: Manifest,
	folds: Parameters<typeof declareFolds>[1] = [],
) => ({
	...manifest,
	scripts: [],
	operations: [],
	entitySchemas: declareFolds(manifest.entitySchemas, folds),
});

it("accepts every declared Media and Fitness query through complete system ingestion", () => {
	const plugins = [
		{
			id: "media-owner",
			scope: "system" as const,
			manifest: declared(mediaPlugin, [mediaHistoryFold]),
		},
		{ id: "fitness-owner", scope: "system" as const, manifest: declared(fitnessPlugin) },
		{ id: "fixture-owner", scope: "system" as const, manifest: declared(fixturePlugin) },
	];
	expect(() => validateDefinitionSet(kernelDefinitionSource(), plugins)).not.toThrow();
});
