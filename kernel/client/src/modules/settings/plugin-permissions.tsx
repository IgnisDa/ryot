import { clientCapabilityLabels } from "@ryot-io/contract/modules/plugins/activation-review";
import type { PluginClientCapability } from "@ryot-io/contract/modules/plugins/manifest/client";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { RowGroup, StatusMessage, SwitchRow } from "@ryot-io/plugin-ui-sdk";
import type { PluginClientCatalogEntry } from "@ryot-io/ryotql-recipes/plugin-client-catalog";
import { useRouteContext } from "@tanstack/react-router";
import { Effect } from "effect";
import { useState, useSyncExternalStore } from "react";

import { capabilityDetails } from "#/modules/device/capability-copy";
import { DeviceService } from "#/modules/device/service";
import { IosLiveActivitiesService } from "#/modules/ios-live-activities/service";
import { usePluginDataAccess } from "#/modules/plugins/catalog/data-access";
import { usePluginCatalog } from "#/modules/plugins/catalog/provider";
import { devicePermissionKey } from "#/persistence/plugin-permissions";
import { ClientStorage } from "#/persistence/storage";

export function PluginPermissions(props: {
	readonly plugin: Pick<
		PluginClientCatalogEntry,
		"dataAllowed" | "activationId" | "capabilities" | "installationId"
	>;
}) {
	const t = useT();
	const { scope, runtime } = useRouteContext({ from: "/_authenticated" });
	const { permissions } = runtime.runSync(ClientStorage);
	const [failed, setFailed] = useState(false);
	useSyncExternalStore(permissions.subscribe, () => permissions.snapshot(scope));
	const { dataAllowed, activationId, capabilities, installationId } = props.plugin;
	const dataAccess = usePluginDataAccess();
	const { catalog } = usePluginCatalog();
	const [choice, setChoice] = useState({ catalog, allowed: dataAllowed });
	// The choice shows until the catalog that carries it arrives, and from then on the catalog does.
	const choosing = dataAccess.isPending || (choice.catalog === catalog && !dataAccess.isError);

	function setData(allow: boolean) {
		setChoice({ catalog, allowed: allow });
		dataAccess.set({ allowed: allow, installations: [{ activationId, installationId }] });
	}

	function setCapability(capability: PluginClientCapability, allow: boolean) {
		const saved = permissions.decide(scope, devicePermissionKey(installationId, capability), allow);
		setFailed(!saved);
		if (!saved || allow) {
			return;
		}
		const cleanup: Effect.Effect<void, unknown> =
			capability === "live-activities"
				? runtime.runSync(IosLiveActivitiesService).revoke(scope, installationId)
				: runtime.runSync(DeviceService).revoke(scope, installationId, capability);
		runtime.runFork(cleanup.pipe(Effect.catch(() => Effect.sync(() => setFailed(true)))));
	}

	return (
		<section className="grid gap-2">
			<h2 className="text-label font-semibold text-text-muted">
				{t(kernelMessage("client.permissions.title"))}
			</h2>
			{failed || dataAccess.isError ? (
				<StatusMessage tone="error">{t(kernelMessage("client.permissions.error"))}</StatusMessage>
			) : null}
			<RowGroup>
				<SwitchRow
					onChange={setData}
					disabled={dataAccess.isPending}
					checked={choosing ? choice.allowed : dataAllowed}
					title={t(kernelMessage("client.permissions.access"))}
					description={t(kernelMessage("client.permissions.access-detail"))}
				/>
				{(capabilities ?? []).map((capability) => {
					const allowed = permissions.decision(
						scope,
						devicePermissionKey(installationId, capability),
					);
					return allowed === undefined ? null : (
						<SwitchRow
							key={capability}
							checked={allowed}
							title={t(clientCapabilityLabels[capability])}
							description={t(capabilityDetails[capability])}
							onChange={(allow) => setCapability(capability, allow)}
						/>
					);
				})}
			</RowGroup>
		</section>
	);
}
