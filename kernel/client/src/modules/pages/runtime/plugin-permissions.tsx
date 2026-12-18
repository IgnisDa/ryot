import type { PreparedClientPage } from "@ryot-io/contract/modules/pages/schemas";
import { clientCapabilityLabels } from "@ryot-io/contract/modules/plugins/activation-review";
import type { PluginClientCapability } from "@ryot-io/contract/modules/plugins/manifest";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import type {
	PluginDeviceRequest,
	PluginIosLiveActivityRequest,
} from "@ryot-io/plugin-client-contract";
import { Button, Dialog, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import type { PluginClientCatalog } from "@ryot-io/ryotql-recipes/plugin-client-catalog";
import { Effect, Semaphore } from "effect";
import { useLayoutEffect, useState, useSyncExternalStore } from "react";

import type { ApiScope } from "#/api/scope";
import { pluginCapabilityAvailable } from "#/modules/device/availability";
import type { BackInterceptors } from "#/modules/navigation/back-interceptors";
import { useHostScreenSession } from "#/modules/ui/host-screen-session";
import { dataPermissionKey, devicePermissionKey } from "#/persistence/plugin-permissions";
import type { ClientStorage } from "#/persistence/storage";

type Identity = PreparedClientPage["identity"];
type Permissions = ClientStorage["Service"]["permissions"];
export const canPromptForLiveActivity = (action: PluginIosLiveActivityRequest["action"]) =>
	action === "list" || action === "start";

export function deviceCapability(
	request: Exclude<PluginDeviceRequest, { action: "return-shortcut" }>,
): PluginClientCapability {
	return (
		{
			haptic: "haptics",
			awake: "keep-awake",
			cancel: "scheduled-alerts",
			schedule: "scheduled-alerts",
			"export-file": "file-sharing",
		} as const
	)[request.action];
}
export function deviceOwner(identity: Identity, catalog: PluginClientCatalog) {
	if (
		(identity.kind !== "plugin-page" && identity.kind !== "plugin-saved-view") ||
		identity.contributors.length !== 1
	) {
		return undefined;
	}
	const [owner] = identity.contributors;
	if (
		owner.kind !== "plugin" ||
		owner.pluginId !== identity.pluginId ||
		owner.installationId !== identity.installationId ||
		owner.contentHash !== identity.contentHash
	) {
		return undefined;
	}
	return catalog.find(
		(row) =>
			row.pluginId === owner.pluginId &&
			row.installationId === owner.installationId &&
			row.contentHash === owner.contentHash,
	);
}
export function usePluginPermissions(input: {
	scope: ApiScope;
	active: boolean;
	identity: Identity;
	decline: () => void;
	back: BackInterceptors;
	current: () => boolean;
	permissions: Permissions;
	catalog: PluginClientCatalog;
	embedded: "inline" | "preview" | undefined;
	fresh: () => Effect.Effect<boolean, unknown>;
}) {
	const { scope, catalog, identity, permissions } = input;
	const t = useT();
	const [failed, setFailed] = useState(false);
	const [mutex] = useState(() => Semaphore.makeUnsafe(1));
	useSyncExternalStore(permissions.subscribe, () => permissions.snapshot(scope));
	const plugins = identity.contributors.filter((row) => row.kind === "plugin");
	const preview = identity.kind === "plugin-draft";
	const [acceptedPreview, setAcceptedPreview] = useState<string>();
	const dataKey = dataPermissionKey(plugins.map((row) => row.installationId ?? row.contentHash));
	const consented = () =>
		plugins.length === 0 ||
		(preview ? acceptedPreview === identity.compositionHash : permissions.read(scope)[dataKey]);
	const owner = input.embedded ? undefined : deviceOwner(identity, catalog);
	const { open, session } = useHostScreenSession<
		PluginClientCapability,
		{ kind: "deny" | "allow" | "cancel" }
	>({ kind: "cancel" });
	useLayoutEffect(() => {
		if (!session) {
			return undefined;
		}
		if (!input.active || !owner) {
			session.complete({ kind: "cancel" });
			return undefined;
		}
		return input.back.register(() => {
			session.complete({ kind: "deny" });
			return true;
		});
	}, [session, input.back, input.active, owner]);
	const authorize = (
		capability: PluginClientCapability,
		claimed: string | undefined,
		prompt: boolean,
	) =>
		mutex.withPermit(
			Effect.gen(function* () {
				const denied = { status: "denied" } as const;
				if (
					!owner ||
					!input.current() ||
					!consented() ||
					(claimed !== undefined && owner.pluginId !== claimed) ||
					!owner.capabilities?.includes(capability)
				) {
					return denied;
				}
				if (!pluginCapabilityAvailable(capability)) {
					return { status: "unsupported" } as const;
				}
				const key = devicePermissionKey(owner.installationId, capability);
				const decision = () => permissions.decision(scope, key);
				const authorized = () => input.current() && consented() && decision() === true;
				if (decision() === false || (!prompt && decision() === undefined)) {
					return denied;
				}
				const fresh = input.fresh().pipe(Effect.orElseSucceed(() => false));
				if (!(yield* fresh) || !input.current()) {
					return denied;
				}
				if (decision() === undefined) {
					const answer = yield* open(capability);
					if (
						answer.kind === "cancel" ||
						!input.current() ||
						!consented() ||
						decision() !== undefined
					) {
						return denied;
					}
					if (!permissions.decide(scope, key, answer.kind === "allow")) {
						setFailed(true);
						return denied;
					}
					if (answer.kind === "deny" || !(yield* fresh)) {
						return denied;
					}
				}
				return authorized() ? { authorized, status: "allowed" as const } : denied;
			}),
		);
	const error = failed ? (
		<StatusMessage tone="error">{t(kernelMessage("client.permissions.error"))}</StatusMessage>
	) : null;
	const description = kernelMessage(
		plugins.length > 1 ? "client.permissions.shared" : "client.permissions.data",
	);
	const review = consented() ? null : (
		<section className="grid w-full max-w-lg gap-4 py-2 text-body text-text">
			{input.embedded === "inline" ? (
				<h2 className="text-heading font-semibold">
					{t(kernelMessage("client.permissions.access"))}
				</h2>
			) : null}
			<ul className="grid gap-1 text-heading font-semibold wrap-anywhere">
				{plugins.map((plugin) => {
					const row = catalog.find((item) => item.pluginId === plugin.pluginId);
					return (
						<li key={plugin.pluginId}>
							{row ? t(row.name) : t(kernelMessage("client.permissions.draft"))}
						</li>
					);
				})}
			</ul>
			<p className="text-text-muted">
				{t(preview ? kernelMessage("client.permissions.preview") : description)}
			</p>
			{error}
			<div className="flex flex-wrap gap-2">
				<Button
					disabled={!input.active}
					data-testid="allow-plugin-data"
					onClick={() =>
						preview
							? setAcceptedPreview(identity.compositionHash)
							: setFailed(!permissions.decide(scope, dataKey, true))
					}
				>
					{t(kernelMessage("client.permissions.review"))}
				</Button>
				{input.embedded === undefined ? (
					<Button variant="secondary" onClick={input.decline}>
						{t(kernelMessage("client.permissions.deny"))}
					</Button>
				) : null}
			</div>
		</section>
	);
	const dismiss = () => session?.complete({ kind: "deny" });
	const dialog =
		owner && session && input.active ? (
			<Dialog
				onClose={dismiss}
				title={t(clientCapabilityLabels[session.request])}
				closeLabel={t(kernelMessage("common.action.cancel"))}
				footer={
					<>
						<Button onClick={dismiss} variant="secondary" data-testid="deny-plugin-device">
							{t(kernelMessage("client.permissions.deny"))}
						</Button>
						<Button onClick={() => session.complete({ kind: "allow" })}>
							{t(kernelMessage("client.permissions.allow"))}
						</Button>
					</>
				}
			>
				<p className="wrap-anywhere">
					{t(kernelMessage("client.permissions.question", { name: t(owner.name) }))}
				</p>
			</Dialog>
		) : (
			error
		);
	return { review, dialog, authorize };
}
