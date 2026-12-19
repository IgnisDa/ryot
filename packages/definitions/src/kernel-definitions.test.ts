import { expect, it } from "bun:test";

import { entityBrowserFields } from "@ryot-io/contract/modules/saved-views/entity-browser-fields";
import { kernelText } from "@ryot-io/kernel-messages/message";
import { assert } from "@ryot-io/testing/assert";

import { kernelDefinitionSource } from "./kernel-definitions";

it("keeps source zero limited to generic kernel definitions", () => {
	const source = kernelDefinitionSource();
	expect(source.entitySchemas.map(({ slug }) => slug)).toEqual(["collection"]);
	expect(source.relationshipSchemas.map(({ slug }) => slug)).toEqual(["member-of"]);
	expect(source.savedViews.map(({ name }) => name)).toEqual([
		kernelText("definition.saved-view.all-collections"),
		kernelText("definition.saved-view.calendar"),
		kernelText("definition.saved-view.analytics"),
	]);
	expect(source.savedViews.map(({ slug }) => slug)).toEqual([
		"collections",
		"calendar",
		"analytics",
	]);
	expect(source.savedViews[1]).toMatchObject({
		settings: {},
		icon: "calendar",
		dataSources: null,
		renderer: { kind: "kernel", name: "calendar" },
	});
	const savedView = source.savedViews[0];
	assert(savedView);
	expect(savedView.renderer).toEqual({ kind: "kernel", name: "collection-browser" });
	expect(savedView.settings).toMatchObject({
		sourceName: "savedView",
		layouts: ["grid", "list", "table"],
	});
	const query = savedView.dataSources?.queries["savedView"];
	assert(query?.output.type === "rows");
	expect(query.output.fields).toMatchObject([
		{ key: "entityId" },
		{ key: "name" },
		{ key: "memberCount" },
		{ key: "ownerPluginId" },
		{ key: "entitySchemaSlug" },
		{ key: entityBrowserFields.id },
		{ key: entityBrowserFields.name },
		{ key: entityBrowserFields.restriction },
		{ key: entityBrowserFields.owner },
		{ key: entityBrowserFields.schema },
		{ key: entityBrowserFields.population },
		{ key: entityBrowserFields.translation },
	]);
	expect(source.signalSchemas.map(({ slug }) => slug)).toEqual(["integration.disabled"]);
});
