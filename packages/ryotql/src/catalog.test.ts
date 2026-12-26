import { expect } from "bun:test";

import { it } from "@voila.dev/effect-bun-test";

import {
	type CatalogField,
	type CatalogTable,
	resolveCatalogField,
	type RyotQLAccess,
} from "./catalog";

const textField = (access?: CatalogField["access"]): CatalogField => ({
	kind: "text",
	nullable: false,
	...(access ? { access } : {}),
});

const kernelOnlyTable: CatalogTable = {
	primaryKey: ["id"],
	visibility: { user: { pluginReadable: false } },
	fields: { id: textField(), audit: textField("admin"), secret: textField("kernel") },
};

const kernel = {
	type: "user",
	audience: "kernel",
	accessClass: "standard",
} as const satisfies RyotQLAccess;
const plugin = {
	type: "user",
	audience: "plugin",
	accessClass: "standard",
} as const satisfies RyotQLAccess;
const admin = { type: "admin" } as const satisfies RyotQLAccess;
const system = { type: "plugin" } as const satisfies RyotQLAccess;

const resolvable = (access: RyotQLAccess) =>
	["id", "audit", "secret", "constructor", "toString"].filter(
		(name) => resolveCatalogField(kernelOnlyTable, name, access) !== undefined,
	);

it("resolves restricted fields only for scopes allowed to read them", () => {
	expect(resolvable(kernel)).toEqual(["id", "secret"]);
	expect(resolvable(plugin)).toEqual(["id"]);
	expect(resolvable(system)).toEqual(["id"]);
	expect(resolvable(admin)).toEqual(["id", "audit", "secret"]);
});
