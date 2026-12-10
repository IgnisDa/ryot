import { expect } from "bun:test";

import { PluginId } from "@ryot-io/contract/schema/brands";
import { testCatalog } from "@ryot-io/plugin-client-sdk/testing";
import { assert } from "@ryot-io/testing/assert";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";

import { EntitlementsProvider } from "#/modules/entitlements/context";
import { testI18nWrapper } from "#/modules/i18n/provider.test-support";
import { PluginManagementPanel } from "#/modules/plugins/management/panel";
import type { PluginManagementAction } from "#/modules/plugins/management/service";
import {
	managedInstallation,
	pendingActivation,
} from "#/modules/plugins/management/service.test-fixtures";

const wrapper = testI18nWrapper([testCatalog("private-owner", { "plugin.name": "Whiskey" })]);

it("shows a retained private identity separately from the system copy without loading client code", () => {
	const retained = managedInstallation();
	const system = managedInstallation({
		scope: "system",
		health: "ready",
		healthReason: null,
		incompatibilityReason: null,
		installationId: "system-installation",
		pluginId: PluginId.make("system-owner"),
	});
	const actions: PluginManagementAction[] = [];
	const view = render(
		<PluginManagementPanel
			pending={false}
			feedback={undefined}
			pendingActivations={[]}
			onOpenArchive={() => {}}
			installations={[system, retained]}
			onAction={(action) => actions.push(action)}
		/>,
		{ wrapper: wrapper },
	);
	const [systemDetails, details] = view.container.querySelectorAll("details");
	assert(details);
	assert(systemDetails);
	for (const summary of view.container.querySelectorAll("summary")) {
		fireEvent.click(summary);
	}
	const row = within(details);
	expect(row.queryByText("Built-in")).toBeNull();
	expect(row.getByText("Incompatible")).toBeDefined();
	expect(row.getByText("private-owner")).toBeDefined();
	expect(row.getAllByText(retained.packageId)).toHaveLength(1);
	expect(row.getByText("Completed")).toBeDefined();
	expect(row.getByText("Shown")).toBeDefined();
	expect(row.getByText("package-identity-conflict")).toBeDefined();
	fireEvent.click(row.getByRole("button", { name: "Turn on" }));
	expect(actions).toEqual([{ kind: "state", isHidden: false, installation: retained }]);
	expect(view.container.querySelector("iframe")).toBeNull();
	expect(row.getByRole("link", { name: "Back up data" }).getAttribute("href")).toBe(
		"/settings/backups",
	);
	const systemRow = within(systemDetails);
	expect(systemRow.getByText(`v${system.version} · Built-in`)).toBeDefined();
	expect(systemRow.queryByText("Ready")).toBeNull();
	expect(systemRow.queryByRole("button", { name: "Uninstall" })).toBeNull();
});

it("requires confirmation for exact private removal and offers no system package removal", () => {
	const installation = managedInstallation();
	const actions: PluginManagementAction[] = [];
	const view = render(
		<PluginManagementPanel
			pending={false}
			feedback={undefined}
			pendingActivations={[]}
			onOpenArchive={() => {}}
			installations={[installation]}
			onAction={(action) => actions.push(action)}
		/>,
		{ wrapper: wrapper },
	);
	const summary = view.container.querySelector("summary");
	assert(summary);
	fireEvent.click(summary);
	fireEvent.click(screen.getByRole("button", { name: "Uninstall" }));
	expect(actions).toEqual([]);
	fireEvent.click(screen.getByRole("button", { name: "Uninstall plugin" }));
	expect(actions).toEqual([{ installation, kind: "uninstall" }]);
});

it("says whether an incompatible plugin needs a rebuild or a newer Ryot", () => {
	const installations = [
		managedInstallation({ healthReason: null, incompatibilityReason: "rebuild-required" }),
		managedInstallation({
			healthReason: null,
			installationId: "newer-installation",
			incompatibilityReason: "ryot-upgrade-required",
		}),
	];
	const view = render(
		<PluginManagementPanel
			pending={false}
			onAction={() => {}}
			feedback={undefined}
			pendingActivations={[]}
			onOpenArchive={() => {}}
			installations={installations}
		/>,
		{ wrapper: wrapper },
	);
	for (const summary of view.container.querySelectorAll("summary")) {
		fireEvent.click(summary);
	}
	const [rebuild, newer] = view.container.querySelectorAll("details");
	assert(rebuild);
	assert(newer);
	expect(
		within(rebuild).getByText(
			"This plugin was turned off because it was built for another version of Ryot. Its data is kept. Rebuild it with `ryot plugin build` and update it here.",
		),
	).toBeDefined();
	expect(
		within(newer).getByText(
			"This plugin was turned off because it needs a newer version of Ryot. Its data is kept. Turn it back on once Ryot is updated.",
		),
	).toBeDefined();
});

it("marks a plugin that couldn't be updated for this version of Ryot", () => {
	const installations = [
		managedInstallation({
			health: "ready",
			needsUpdate: true,
			healthReason: null,
			incompatibilityReason: null,
		}),
		managedInstallation({
			health: "ready",
			healthReason: null,
			incompatibilityReason: null,
			installationId: "current-installation",
		}),
	];
	const view = render(
		<PluginManagementPanel
			pending={false}
			onAction={() => {}}
			feedback={undefined}
			pendingActivations={[]}
			onOpenArchive={() => {}}
			installations={installations}
		/>,
		{ wrapper: wrapper },
	);
	for (const summary of view.container.querySelectorAll("summary")) {
		fireEvent.click(summary);
	}
	const [stale, current] = view.container.querySelectorAll("details");
	assert(stale);
	assert(current);
	expect(within(stale).getByText("Needs updating")).toBeDefined();
	expect(
		within(stale).getByText(
			"This plugin couldn't be updated for this version of Ryot, so it keeps running as it was. Update it here with a version of the plugin that works with this version of Ryot.",
		),
	).toBeDefined();
	expect(within(current).queryByText("Needs updating")).toBeNull();
});

it("says which pending update rebuilds a plugin for this version of Ryot", () => {
	const view = render(
		<PluginManagementPanel
			pending={false}
			installations={[]}
			onAction={() => {}}
			feedback={undefined}
			onOpenArchive={() => {}}
			pendingActivations={[
				pendingActivation({ id: "rebuild", source: "rebuild" }),
				pendingActivation({ id: "push", pluginId: PluginId.make("pushed") }),
			]}
		/>,
		{ wrapper: wrapper },
	);
	expect(view.getAllByRole("button", { name: "Decline Whiskey Shelf" })).toHaveLength(2);
	expect(view.getAllByText("Rebuilt for this version of Ryot.")).toHaveLength(1);
});

it("names the plugin a pending activation's approve and decline buttons act on", () => {
	const activation = pendingActivation();
	const actions: PluginManagementAction[] = [];
	const view = render(
		<PluginManagementPanel
			pending={false}
			installations={[]}
			feedback={undefined}
			onOpenArchive={() => {}}
			pendingActivations={[activation]}
			onAction={(action) => actions.push(action)}
		/>,
		{
			wrapper: ({ children }) =>
				wrapper({
					children: <EntitlementsProvider entitlements={["pro"]}>{children}</EntitlementsProvider>,
				}),
		},
	);
	fireEvent.click(view.getByRole("button", { name: "Approve Whiskey Shelf" }));
	fireEvent.click(view.getByRole("button", { name: "Decline Whiskey Shelf" }));
	expect(actions).toEqual([
		{ activation, kind: "approve" },
		{ activation, kind: "decline" },
	]);
});
