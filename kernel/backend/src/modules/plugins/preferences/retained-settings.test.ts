import { expect, it } from "bun:test";

import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";

import { retainedUserSettings } from "./retained-settings";

const theme = (values: ReadonlyArray<string>) =>
	({
		type: "enum",
		description: "Theme",
		label: { key: "test.theme" },
		choices: { kind: "static", values: values.map((value) => ({ value })) },
	}) as const;

const source = {
	type: "enum",
	description: "Library",
	label: { key: "test.library" },
	choices: { kind: "dynamic", source: "libraries" },
} as const;

const density = { type: "string", description: "Density", label: { key: "test.density" } } as const;

it("keeps settings whose definition is unchanged and decodes only the changed ones", () => {
	const base: PropertySchema<unknown> = {
		fields: { source, density, accent: theme(["red"]), theme: theme(["light", "dark"]) },
	};
	const next: PropertySchema<unknown> = {
		fields: { source, density, theme: theme(["dark"]), accent: theme(["red", "blue"]) },
	};
	expect(
		retainedUserSettings(
			{ gone: "x", accent: "red", theme: "light", source: "shelf", density: "compact" },
			base,
			next,
		),
	).toEqual({ accent: "red", source: "shelf", density: "compact" });
	expect(retainedUserSettings({ source: "shelf" }, undefined, next)).toEqual({});
});
