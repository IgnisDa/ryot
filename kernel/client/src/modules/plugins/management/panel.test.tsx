import { expect } from "bun:test";

import { PluginId, PluginRevisionId } from "@ryot-io/contract/schema/brands";
import { testText } from "@ryot-io/kernel-messages/testing";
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
	expect(row.getByText("Allowed")).toBeDefined();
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
			workspaces={[]}
			onAction={() => {}}
			feedback={undefined}
			pendingActivations={[]}
			onOpenArchive={() => {}}
			publisher={lockedPublisher}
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

it("marks a plugin that needs a newer version", () => {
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
			workspaces={[]}
			onAction={() => {}}
			feedback={undefined}
			pendingActivations={[]}
			onOpenArchive={() => {}}
			publisher={lockedPublisher}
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
			"This plugin needs a newer version to work with this version of Ryot or with the plugins it uses, and parts of it may not run until then. Update it here with a newer version of the plugin.",
		),
	).toBeDefined();
	expect(within(current).queryByText("Needs updating")).toBeNull();
});

it("says which pending update rebuilds a plugin for this version of Ryot", () => {
	const view = render(
		<PluginManagementPanel
			pending={false}
			workspaces={[]}
			installations={[]}
			onAction={() => {}}
			feedback={undefined}
			onOpenArchive={() => {}}
			publisher={lockedPublisher}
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

it("says how many parts of a pending draft build went untried", () => {
	const activation = pendingActivation({ source: "draft" });
	const view = render(
		<PluginManagementPanel
			pending={false}
			workspaces={[]}
			installations={[]}
			onAction={() => {}}
			feedback={undefined}
			onOpenArchive={() => {}}
			publisher={lockedPublisher}
			pendingActivations={[{ ...activation, review: { ...activation.review, untried: 2 } }]}
		/>,
		{ wrapper: wrapper },
	);
	expect(
		view.getByText("2 new or changed actions and data reads weren't tried first"),
	).toBeTruthy();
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

it("marks each private plugin's draft by how it differs from what runs", () => {
	const installations = ["failed", "waiting", "inactive", "current"].map((id) =>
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
			onOpenArchive={() => {}}
			publisher={lockedPublisher}
			installations={installations}
			pendingActivations={[pendingActivation({ pluginId: PluginId.make("waiting") })]}
			workspaces={[
				pluginWorkspace({
					pluginId: PluginId.make("failed"),
					build: {
						status: "failed",
						diagnostics: [
							{
								code: "TS2304",
								phase: "compile",
								severity: "error",
								message: "Cannot find name 'query'.",
							},
						],
					},
				}),
				pluginWorkspace({ pluginId: PluginId.make("waiting") }),
				pluginWorkspace({ pluginId: PluginId.make("inactive") }),
				pluginWorkspace({
					pluginId: PluginId.make("current"),
					build: { preview: null, isActive: true, status: "built", contentHash: "source-hash" },
				}),
			]}
		/>,
		{ wrapper: wrapper },
	);
	for (const summary of view.container.querySelectorAll("summary")) {
		fireEvent.click(summary);
	}
	const [failed, waiting, inactive, current] = view.container.querySelectorAll("details");
	assert(failed);
	assert(waiting);
	assert(inactive);
	assert(current);
	expect(within(failed).getByText("Build failed")).toBeDefined();
	expect(within(failed).getByText("Cannot find name 'query'.")).toBeDefined();
	expect(within(failed).queryByRole("link", { name: /^Preview/ })).toBeNull();
	expect(within(waiting).getByText("Waiting for approval")).toBeDefined();
	expect(within(inactive).getByText("Draft not active yet")).toBeDefined();
	expect(within(inactive).getByRole("link", { name: "Preview Whiskey" }).getAttribute("href")).toBe(
		"/plugin-preview/private-owner?path=%2F&revisionId=draft-revision&draftRevision=3",
	);
	expect(within(current).queryByText("Draft not active yet")).toBeNull();
	expect(within(current).queryByRole("link", { name: /^Preview/ })).toBeNull();
	expect(within(current).getByRole("button", { name: "View source of Whiskey" })).toBeDefined();
});

it("exports a private plugin's active revision and downloads only a draft that differs from it", () => {
	const ready = { health: "ready", healthReason: null, incompatibilityReason: null } as const;
	const exported = managedInstallation(ready);
	const current = managedInstallation({
		...ready,
		installationId: "current",
		pluginId: PluginId.make("current"),
	});
	const system = managedInstallation({
		...ready,
		scope: "system",
		installationId: "system",
		pluginId: PluginId.make("system"),
	});
	const draft = pluginWorkspace({
		isActivated: false,
		pluginId: PluginId.make("draft-plugin"),
		name: { key: "plugin.name", namespace: "draft-plugin" },
		nameCatalogs: { en: testCatalog("unused", { "plugin.name": "Reading list" }).catalog },
	});
	const actions: PluginManagementAction[] = [];
	const view = render(
		<PluginManagementPanel
			pending={false}
			feedback={undefined}
			pendingActivations={[]}
			onOpenArchive={() => {}}
			publisher={lockedPublisher}
			installations={[exported, current, system]}
			onAction={(action) => actions.push(action)}
			workspaces={[
				pluginWorkspace(),
				draft,
				pluginWorkspace({
					pluginId: PluginId.make("current"),
					build: { preview: null, isActive: true, status: "built", contentHash: "source-hash" },
				}),
			]}
		/>,
		{ wrapper: wrapper },
	);
	for (const summary of view.container.querySelectorAll("summary")) {
		fireEvent.click(summary);
	}
	const [exportedRow, currentRow, systemRow] = view.container.querySelectorAll("details");
	assert(exportedRow);
	assert(currentRow);
	assert(systemRow);
	fireEvent.click(within(exportedRow).getByRole("button", { name: "Export" }));
	fireEvent.click(within(exportedRow).getByRole("button", { name: "Download draft of Whiskey" }));
	expect(within(currentRow).getByRole("button", { name: "Export" })).toBeDefined();
	expect(within(currentRow).queryByRole("button", { name: /^Download draft/ })).toBeNull();
	expect(within(systemRow).queryByRole("button", { name: "Export" })).toBeNull();
	fireEvent.click(view.getByRole("button", { name: "Download draft of Reading list" }));
	const revision = { pluginId: exported.pluginId, packageId: exported.packageId };
	expect(actions).toEqual([
		{
			kind: "export",
			installationId: exported.installationId,
			revision: { ...revision, contentHash: "source-hash" },
		},
		{
			kind: "export",
			installationId: exported.installationId,
			revision: { ...revision, contentHash: "draft-hash" },
		},
		{
			kind: "export",
			installationId: undefined,
			revision: { ...revision, pluginId: draft.pluginId, contentHash: "draft-hash" },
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

it("shows a refused publisher as the publisher field's error", () => {
	const view = render(
		<PluginManagementPanel
			pending={false}
			workspaces={[]}
			installations={[]}
			onAction={() => {}}
			pendingActivations={[]}
			onOpenArchive={() => {}}
			publisher={{ canChange: true, publisher: null }}
			feedback={{
				tone: "error",
				field: "publisher",
				installationId: undefined,
				message: testText("This publisher is reserved for Ryot's own plugins. Choose another."),
			}}
		/>,
		{ wrapper: wrapper },
	);
	const field = view.getByRole("textbox", { name: "Publisher" });
	expect(view.getAllByRole("alert").map((alert) => alert.textContent)).toEqual([
		"This publisher is reserved for Ryot's own plugins. Choose another.",
	]);
	expect(field.getAttribute("aria-invalid")).toBe("true");
});

it("edits the publisher only while it can still change", () => {
	const actions: PluginManagementAction[] = [];
	const panel = (publisher: { readonly canChange: boolean; readonly publisher: null | string }) => (
		<PluginManagementPanel
			pending={false}
			workspaces={[]}
			installations={[]}
			feedback={undefined}
			publisher={publisher}
			pendingActivations={[]}
			onOpenArchive={() => {}}
			onAction={(action) => actions.push(action)}
		/>
	);
	const view = render(panel({ canChange: true, publisher: null }), { wrapper: wrapper });
	const field = view.getByRole("textbox", { name: "Publisher" });
	fireEvent.change(field, { target: { value: "Reading Room" } });
	fireEvent.click(view.getByRole("button", { name: "Save publisher" }));
	expect(view.getByRole("alert").textContent).toBe(
		"Use lowercase letters and numbers, separated by single hyphens.",
	);
	fireEvent.change(field, { target: { value: "reading-room" } });
	fireEvent.click(view.getByRole("button", { name: "Save publisher" }));
	expect(actions).toEqual([{ kind: "publisher", publisher: "reading-room" }]);
	view.rerender(panel({ canChange: false, publisher: "reading-room" }));
	expect(view.queryByRole("textbox", { name: "Publisher" })).toBeNull();
	expect(view.getByText("reading-room")).toBeDefined();
	expect(
		view.getByText("You can change it only while you have no plugins of your own."),
	).toBeDefined();
});
