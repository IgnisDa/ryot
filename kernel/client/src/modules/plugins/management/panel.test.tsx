import { expect } from "bun:test";

import { PluginId, PluginRevisionId } from "@ryot-io/contract/schema/brands";
import { testCatalog } from "@ryot-io/plugin-client-sdk/testing";
import { assert } from "@ryot-io/testing/assert";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";

import { EntitlementsProvider } from "#/modules/entitlements/context";
import { testI18nWrapper } from "#/modules/i18n/provider.test-support";
import { PluginManagementPanel } from "#/modules/plugins/management/panel";
import type { PluginManagementAction } from "#/modules/plugins/management/service";
import {
	lockedPublisher,
	managedInstallation,
	pendingActivation,
	pluginWorkspace,
} from "#/modules/plugins/management/service.test-fixtures";

const installationCards = (container: HTMLElement) =>
	[...container.querySelectorAll("details")].filter(
		(details) => details.parentElement?.closest("details") === null,
	);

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
			workspaces={[]}
			feedback={undefined}
			pendingActivations={[]}
			onOpenArchive={() => {}}
			publisher={lockedPublisher}
			installations={[system, retained]}
			onAction={(action) => actions.push(action)}
		/>,
		{ wrapper: wrapper },
	);
	const [systemDetails, details] = installationCards(view.container);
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

it("explains a plugin's problem in the notice and keeps the recorded reason in technical details", () => {
	const view = render(
		<PluginManagementPanel
			pending={false}
			workspaces={[]}
			onAction={() => {}}
			feedback={undefined}
			pendingActivations={[]}
			onOpenArchive={() => {}}
			publisher={lockedPublisher}
			installations={[
				managedInstallation({
					health: "failed",
					incompatibilityReason: null,
					healthReason: "Plugin installation bootstrap failed: first",
				}),
			]}
		/>,
		{ wrapper },
	);
	expect(
		view.getByText("This plugin didn't finish setting up. Turn it on to try again."),
	).toBeDefined();
	expect(
		view
			.getByText("Plugin installation bootstrap failed: first")
			.closest("details")
			?.querySelector("summary")?.textContent,
	).toBe("Technical details");
});

it("requires confirmation for exact private removal and offers no system package removal", () => {
	const installation = managedInstallation();
	const actions: PluginManagementAction[] = [];
	const view = render(
		<PluginManagementPanel
			pending={false}
			workspaces={[]}
			feedback={undefined}
			pendingActivations={[]}
			onOpenArchive={() => {}}
			publisher={lockedPublisher}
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

it("names the plugin a pending activation's approve and decline buttons act on", () => {
	const activation = pendingActivation();
	const actions: PluginManagementAction[] = [];
	const view = render(
		<PluginManagementPanel
			pending={false}
			workspaces={[]}
			installations={[]}
			feedback={undefined}
			onOpenArchive={() => {}}
			publisher={lockedPublisher}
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
	expect(view.getByText("Updates from v1.0.0 to v1.1.0")).toBeTruthy();
	expect(view.getByRole("heading", { name: "What's new in this version" })).toBeTruthy();
	fireEvent.click(view.getByRole("button", { name: "Approve Whiskey Shelf" }));
	fireEvent.click(view.getByRole("button", { name: "Decline Whiskey Shelf" }));
	expect(actions).toEqual([
		{ activation, kind: "approve" },
		{ activation, kind: "decline" },
	]);
});

it("previews the inactive draft revision and withholds preview after a failed build", () => {
	const installations = ["failed", "inactive"].map((id) =>
		managedInstallation({
			health: "ready",
			healthReason: null,
			installationId: id,
			incompatibilityReason: null,
			pluginId: PluginId.make(id),
		}),
	);
	const view = render(
		<PluginManagementPanel
			pending={false}
			onAction={() => {}}
			feedback={undefined}
			pendingActivations={[]}
			onOpenArchive={() => {}}
			publisher={lockedPublisher}
			installations={installations}
			workspaces={[
				pluginWorkspace({
					pluginId: PluginId.make("failed"),
					build: { diagnostics: [], status: "failed" },
				}),
				pluginWorkspace({ pluginId: PluginId.make("inactive") }),
			]}
		/>,
		{ wrapper },
	);
	for (const summary of view.container.querySelectorAll("summary")) {
		fireEvent.click(summary);
	}
	const [failed, inactive] = installationCards(view.container);
	assert(failed);
	assert(inactive);
	expect(within(failed).queryByRole("link", { name: /^Preview/ })).toBeNull();
	expect(within(inactive).getByRole("link", { name: "Preview Whiskey" }).getAttribute("href")).toBe(
		"/plugin-preview/private-owner?path=%2F&revisionId=draft-revision&draftRevision=3",
	);
});

it("downloads only a private draft revision that differs from the active revision", () => {
	const ready = { health: "ready", healthReason: null, incompatibilityReason: null } as const;
	const exported = managedInstallation(ready);
	const current = managedInstallation({
		...ready,
		installationId: "current",
		pluginId: PluginId.make("current"),
	});
	const actions: PluginManagementAction[] = [];
	const view = render(
		<PluginManagementPanel
			pending={false}
			feedback={undefined}
			pendingActivations={[]}
			onOpenArchive={() => {}}
			publisher={lockedPublisher}
			installations={[exported, current]}
			onAction={(action) => actions.push(action)}
			workspaces={[
				pluginWorkspace(),
				pluginWorkspace({
					pluginId: PluginId.make("current"),
					build: { preview: null, isActive: true, status: "built", contentHash: "source-hash" },
				}),
			]}
		/>,
		{ wrapper },
	);
	for (const summary of view.container.querySelectorAll("summary")) {
		fireEvent.click(summary);
	}
	const [exportedRow, currentRow] = installationCards(view.container);
	assert(exportedRow);
	assert(currentRow);
	fireEvent.click(within(exportedRow).getByRole("button", { name: "Download draft of Whiskey" }));
	expect(within(currentRow).queryByRole("button", { name: /^Download draft/ })).toBeNull();
	expect(actions).toEqual([
		{
			kind: "export",
			installationId: exported.installationId,
			revision: {
				contentHash: "draft-hash",
				pluginId: exported.pluginId,
				packageId: exported.packageId,
			},
		},
	]);
});

it("lists plugins never activated as drafts named from their build and discards one after confirmation", () => {
	const draft = pluginWorkspace({
		isActivated: false,
		pluginId: PluginId.make("draft-plugin"),
		name: { key: "plugin.name", namespace: "draft-plugin" },
		nameCatalogs: { en: testCatalog("unused", { "plugin.name": "Reading list" }).catalog },
		build: {
			isActive: false,
			status: "built",
			contentHash: "draft-hash",
			preview: {
				draftRevision: 3,
				pluginId: PluginId.make("draft-plugin"),
				revisionId: PluginRevisionId.make("draft-revision"),
			},
		},
	});
	const untitled = pluginWorkspace({
		name: null,
		isActivated: false,
		nameCatalogs: null,
		pluginId: PluginId.make("untitled-plugin"),
		build: { diagnostics: [], status: "failed" },
	});
	const actions: PluginManagementAction[] = [];
	const view = render(
		<PluginManagementPanel
			pending={false}
			installations={[]}
			feedback={undefined}
			pendingActivations={[]}
			onOpenArchive={() => {}}
			publisher={lockedPublisher}
			workspaces={[draft, untitled]}
			onAction={(action) => actions.push(action)}
		/>,
		{ wrapper: wrapper },
	);
	const drafts = within(
		view.getByRole("heading", { name: "Drafts" }).closest("section") ?? view.container,
	);
	expect(drafts.getByText("Reading list")).toBeDefined();
	expect(drafts.queryByText("Draft not active yet")).toBeNull();
	expect(drafts.getByRole("link", { name: "Preview Reading list" })).toBeDefined();
	expect(drafts.getByText("Untitled plugin")).toBeDefined();
	expect(drafts.getByText("Build failed")).toBeDefined();
	expect(drafts.queryByRole("link", { name: "Preview Untitled plugin" })).toBeNull();
	fireEvent.click(drafts.getByRole("button", { name: "Discard Reading list" }));
	expect(actions).toEqual([]);
	expect(screen.getByText("Discard Reading list?")).toBeDefined();
	fireEvent.click(screen.getByRole("button", { name: "Discard draft" }));
	expect(actions).toEqual([{ kind: "discard", workspace: draft }]);
});
