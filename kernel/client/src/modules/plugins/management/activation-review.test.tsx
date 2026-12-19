import { expect } from "bun:test";

import type { PluginActivationReview } from "@ryot-io/contract/modules/plugins/schemas";
import { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { testCatalog } from "@ryot-io/plugin-client-sdk/testing";
import { render, screen, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";

import { testI18nWrapper } from "#/modules/i18n/provider.test-support";
import { ActivationReview, ReviewI18n } from "#/modules/plugins/management/activation-review";
import {
	managedInstallation,
	pendingActivation,
} from "#/modules/plugins/management/service.test-fixtures";

const wrapper = testI18nWrapper([testCatalog("private-owner", { "plugin.name": "Whiskey" })]);

const review = (overrides: Partial<PluginActivationReview>): PluginActivationReview => ({
	...pendingActivation().review,
	baseCatalogs: {
		en: testCatalog("unused", { "type.cask": "Cask", "field.proof": "Proof" }).catalog,
	},
	catalogs: {
		en: testCatalog("unused", {
			"type.bottle": "Bottle",
			"field.region": "Region",
			"type.tasting": "Tasting",
			"plugin.name": "Whiskey Shelf",
			"plugin.description": "Tracks tastings.",
		}).catalog,
	},
	...overrides,
});

const renderReview = (props: {
	readonly isUpdate: boolean;
	readonly review: PluginActivationReview;
}) => {
	const { activeVersion, ...candidate } = props.review;
	const reviewed: PluginActivationReview = props.isUpdate
		? { ...candidate, activeVersion: activeVersion ?? "1.0.0" }
		: candidate;
	return render(
		<ReviewI18n review={reviewed}>
			<ActivationReview review={reviewed} installations={[managedInstallation()]} />
		</ReviewI18n>,
		{ wrapper },
	);
};

const section = (name: string) =>
	within(screen.getByRole("heading", { name }).parentElement ?? document.body);

it("names removed types and fields from the active revision and the rest from the candidate", () => {
	renderReview({
		isUpdate: true,
		review: review({
			changes: [],
			impact: [
				{ count: 3, type: "entity", kind: "type-removed", name: { key: "type.cask" } },
				{ count: 1, type: "event", kind: "type-removed", name: { key: "type.cask" } },
				{
					count: 2,
					type: "entity",
					kind: "property-removed",
					name: { key: "type.bottle" },
					property: { key: "field.proof" },
				},
				{
					count: 5,
					type: "event",
					kind: "values-removed",
					name: { key: "type.tasting" },
					property: { key: "field.region" },
				},
				{
					count: 1,
					type: "entity",
					kind: "default-backfilled",
					name: { key: "type.bottle" },
					property: { key: "field.region" },
				},
				{ count: 4, kind: "settings-dropped" },
				{ count: 6, name: { key: "type.cask" }, kind: "linked-events-removed" },
				{ count: 1, kind: "links-removed", name: { key: "type.cask" } },
				{ count: 2, name: { key: "type.cask" }, kind: "collection-memberships-removed" },
				{ count: 7, kind: "references-cleared", name: { key: "type.cask" } },
			],
		}),
	});
	const impact = section("Changes to your data");
	expect(impact.getAllByText("Cask")).toHaveLength(6);
	expect(impact.getByText("Deletes 3 items")).toBeTruthy();
	expect(impact.getByText("Deletes 1 event")).toBeTruthy();
	expect(impact.getByText("Proof (Bottle)")).toBeTruthy();
	expect(impact.getByText("Clears it from 2 items")).toBeTruthy();
	expect(impact.getByText("Region (Tasting)")).toBeTruthy();
	expect(impact.getByText("Clears values that no longer fit from 5 events")).toBeTruthy();
	expect(impact.getByText("Region (Bottle)")).toBeTruthy();
	expect(impact.getByText("Fills in the default for 1 item")).toBeTruthy();
	expect(impact.getByText("Resets 4 choices that no longer apply")).toBeTruthy();
	expect(impact.getByText("Deletes 6 events linked to them")).toBeTruthy();
	expect(impact.getByText("Deletes 1 link to other items")).toBeTruthy();
	expect(impact.getByText("Removes 2 entries from your collections")).toBeTruthy();
	expect(impact.getByText("Clears references to them from 7 events")).toBeTruthy();
	expect(screen.queryByText("Nothing here needs your approval.")).toBeNull();
	expect(screen.queryByRole("heading", { name: "What's new in this version" })).toBeNull();
});

it("describes each new kind of access by what it lets the plugin do, without its slugs", () => {
	const view = renderReview({
		isUpdate: false,
		review: review({
			impact: [],
			changes: [
				{ kind: "site", origin: "https://*.cdn.example.com" },
				{ kind: "site", origin: "https://*" },
				{ kind: "site", origin: "http://media.lan:8096" },
				{ kind: "schedule", description: "Refreshes prices" },
				{ kind: "infrequent-schedule" },
				{
					stage: "after",
					kind: "reaction",
					target: {
						resource: "event",
						operation: "create",
						event: { key: "type.tasting" },
						entity: { key: "type.bottle" },
					},
				},
				{
					stage: "after",
					kind: "reaction",
					target: {
						operation: "update",
						resource: "relationship",
						relationship: { namespace: "kernel", key: "definition.relationship-schema.member-of" },
					},
				},
				{
					stage: "after",
					kind: "reaction",
					target: {
						type: "entity",
						operation: "delete",
						resource: "dependency",
						dependency: { scope: "user", packageId: PluginPackageId.make("test/whiskey") },
					},
				},
				{ reason: "access", kind: "operation", auth: "integration", title: "Log tasting" },
				{ lot: "sink", kind: "integration", name: { key: "type.bottle" } },
				{ kind: "client-capability", capability: "file-sharing" },
				{ kind: "capability", capability: "getOAuthAccessToken" },
				{ kind: "capability", capability: "getUserSettings" },
				{ kind: "signal-type", name: { key: "type.tasting" } },
				{
					kind: "plugin-dependency",
					reference: { scope: "user", packageId: PluginPackageId.make("test/whiskey") },
				},
				{
					kind: "plugin-export",
					reference: { scope: "system", packageId: PluginPackageId.make("test/whiskey") },
				},
				{ kind: "fold-input", subject: { entity: { key: "type.bottle" } } },
				{
					kind: "fold-input",
					subject: {
						dependency: { scope: "user", packageId: PluginPackageId.make("test/whiskey") },
					},
				},
			],
		}),
	});
	const changes = section("What it can do");
	for (const text of [
		"Subdomains of cdn.example.com",
		"Any website",
		"http://media.lan:8096",
		"Refreshes prices",
		"Runs on a schedule",
		"Runs on a schedule your server sets",
		"Tasting (Bottle)",
		"Runs after one is added",
		"In collection",
		"Runs after one is changed",
		"Runs after an item in it is deleted",
		"Log tasting",
		"Apps you connect can now run it",
		"New webhook integration",
		"Share files",
		"Only if you allow it on this device.",
		"Uses your connected accounts",
		"Reads your preferences for it",
		"Uses its data",
		"Another plugin",
		"Uses parts of its screens",
		"Keeps derived data about each one",
		"Keeps derived data about your items in it",
	]) {
		expect(changes.getByText(text)).toBeTruthy();
	}
	expect(changes.getAllByText("Whiskey")).toHaveLength(3);
	expect(view.container.textContent).not.toContain("test/whiskey");
	expect(view.container.textContent.toLowerCase()).not.toContain("signal");
	expect(screen.queryByRole("heading", { name: "Changes to your data" })).toBeNull();
});

it("says when nothing in an update needs approval", () => {
	renderReview({ isUpdate: true, review: review({ impact: [], changes: [] }) });
	expect(screen.getByText("Nothing here needs your approval.")).toBeTruthy();
	expect(screen.queryByRole("list")).toBeNull();
});

it("shows nothing for a first install that needs no approval", () => {
	const view = renderReview({ isUpdate: false, review: review({ impact: [], changes: [] }) });
	expect(view.container.textContent).toBe("");
});

it("counts the parts of a draft build its agent didn't try, only when there are some", () => {
	renderReview({
		isUpdate: false,
		review: review({
			untried: 2,
			impact: [],
			changes: [{ auth: "user", reason: "added", kind: "operation", title: "Log tasting" }],
		}),
	});
	expect(
		screen.getByText("2 new or changed actions and data reads weren't tried first"),
	).toBeTruthy();
	renderReview({ isUpdate: false, review: review({ impact: [], changes: [] }) });
	expect(screen.getAllByText(/weren't tried first/)).toHaveLength(1);
});
