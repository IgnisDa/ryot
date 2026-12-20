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

it("describes each new kind of access by what it lets the plugin do, without its slugs", () => {
	const view = renderReview({
		isUpdate: false,
		review: review({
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
	renderReview({ isUpdate: true, review: review({ changes: [] }) });
	expect(screen.getByText("Nothing here needs your approval.")).toBeTruthy();
	expect(screen.queryByRole("list")).toBeNull();
});

it("shows nothing for a first install that needs no approval", () => {
	const view = renderReview({ isUpdate: false, review: review({ changes: [] }) });
	expect(view.container.textContent).toBe("");
});

it("counts the parts of a draft build its agent didn't try, only when there are some", () => {
	renderReview({
		isUpdate: false,
		review: review({
			untried: 2,
			changes: [{ auth: "user", reason: "added", kind: "operation", title: "Log tasting" }],
		}),
	});
	expect(
		screen.getByText("2 new or changed actions and data reads weren't tried first"),
	).toBeTruthy();
	renderReview({ isUpdate: false, review: review({ changes: [] }) });
	expect(screen.getAllByText(/weren't tried first/)).toHaveLength(1);
});
