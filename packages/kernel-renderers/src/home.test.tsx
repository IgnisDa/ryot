import { afterEach, expect } from "bun:test";

import { PluginId } from "@ryot-io/contract/schema/brands";
import type { ClientPageContext } from "@ryot-io/plugin-client-contract";
import type { HomeSectionProps } from "@ryot-io/plugin-client-sdk/plugin";
import {
	disposePluginBridges,
	mountPluginPage,
	routeLocation,
	testCatalog,
} from "@ryot-io/plugin-client-sdk/testing";
import { screen, waitFor } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import HomeSectionsPage from "./home";

afterEach(() => {
	disposePluginBridges();
});

const context: ClientPageContext = {
	view: null,
	settings: {},
	contributors: [],
	dataSources: null,
	route: { params: {} },
	target: { kind: "home" },
	renderer: { name: "Home", kind: "kernel" },
};

const FixtureSection = ({ reference }: HomeSectionProps) => <p>{reference.pluginId}</p>;

it.effect("renders every section under its heading, each failing on its own", () =>
	Effect.gen(function* () {
		const page = mountPluginPage(HomeSectionsPage, {
			page: context,
			catalogs: [
				testCatalog("test-sections", {
					"section.first": "First",
					"section.third": "Third",
					"section.second": "Second",
				}),
			],
			sections: {
				home: [
					{
						icon: "box",
						slug: "first",
						ownerPluginId: PluginId.make("first-local"),
						load: () => Promise.resolve(FixtureSection),
						name: { key: "section.first", namespace: "test-sections" },
					},
					{
						icon: "box",
						slug: "second",
						ownerPluginId: PluginId.make("second-local"),
						load: () => Promise.reject(new Error("Unavailable")),
						name: { key: "section.second", namespace: "test-sections" },
					},
					{
						load: null,
						icon: "box",
						slug: "third",
						ownerPluginId: PluginId.make("third-local"),
						name: { key: "section.third", namespace: "test-sections" },
					},
				],
			},
		});
		page.navigate(routeLocation("/"));
		yield* Effect.promise(() =>
			waitFor(() => expect(screen.getByText("first-local")).toBeDefined()),
		);
		expect(
			screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent),
		).toEqual(["First", "Second", "Third"]);
		yield* Effect.promise(() =>
			waitFor(() => expect(screen.getByText("Couldn't load this section.")).toBeDefined()),
		);
		expect(
			screen.getByText("This section isn't available right now. Reload the page to try again."),
		).toBeDefined();
	}),
);
