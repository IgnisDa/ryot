import type { PreparedClientPage } from "@ryot-io/contract/modules/pages/schemas";
import { clientCapabilityLabels } from "@ryot-io/contract/modules/plugins/activation-review";
import type { PluginClientCapability } from "@ryot-io/contract/modules/plugins/manifest/client";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import type {
	PluginDeviceRequest,
	PluginIosLiveActivityRequest,
} from "@ryot-io/plugin-client-contract";
import { Button, Dialog, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import type { PluginClientCatalog } from "@ryot-io/ryotql-recipes/plugin-client-catalog";
import { Array as Arr, Effect, Semaphore } from "effect";
import { type ReactNode, useLayoutEffect, useState, useSyncExternalStore } from "react";

import type { ApiScope } from "#/api/scope";
import { pluginCapabilityAvailable } from "#/modules/device/availability";
import { capabilitiesQuestion, capabilityDetails } from "#/modules/device/capability-copy";
import type { BackInterceptors } from "#/modules/navigation/back-interceptors";
import { usePluginDataAccess } from "#/modules/plugins/catalog/data-access";
import { useHostScreenSession } from "#/modules/ui/host-screen-session";
import { DATA_ACCESS_ASKED, devicePermissionKey } from "#/persistence/plugin-permissions";
import type { ClientStorage } from "#/persistence/storage";

import { HomeDataConsent, PluginDataConsent } from "./plugin-data-consent";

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
			"allow-exact-alerts": "scheduled-alerts",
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
const allowedInstallations = (catalog: PluginClientCatalog): ReadonlySet<null | string> =>
	new Set(catalog.flatMap((row) => (row.dataAllowed ? [row.installationId] : [])));

/**
 * The plugins behind a page that may not use the person's data yet. A preview asks for all of them,
 * since its draft can differ from what the person allowed.
 */
const awaitingData = (identity: Identity, catalog: PluginClientCatalog) => {
	const allowed = allowedInstallations(catalog);
	return identity.contributors
		.filter((row) => row.kind === "plugin")
		.filter((row) => identity.kind === "plugin-draft" || !allowed.has(row.installationId));
};

export const awaitsDataConsent = (identity: Identity, catalog: PluginClientCatalog) =>
	awaitingData(identity, catalog).length > 0;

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
	const preview = identity.kind === "plugin-draft";
	const [acceptedPreview, setAcceptedPreview] = useState<string>();
	const dataAccess = usePluginDataAccess();
	const waiting = awaitingData(identity, catalog);
	const consented = () =>
		waiting.length === 0 || (preview && acceptedPreview === identity.compositionHash);
	const owner = input.embedded ? undefined : deviceOwner(identity, catalog);
	const { open, session } = useHostScreenSession<
		Arr.NonEmptyReadonlyArray<PluginClientCapability>,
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
				const keyOf = (item: PluginClientCapability) =>
					devicePermissionKey(owner.installationId, item);
				const decision = () => permissions.decision(scope, keyOf(capability));
				const authorized = () => input.current() && consented() && decision() === true;
				if (decision() === false || (!prompt && decision() === undefined)) {
					return denied;
				}
				const fresh = input.fresh().pipe(Effect.orElseSucceed(() => false));
				if (!(yield* fresh) || !input.current()) {
					return denied;
				}
				if (decision() === undefined) {
					const asked = [
						capability,
						...owner.capabilities.filter(
							(item) =>
								item !== capability &&
								pluginCapabilityAvailable(item) &&
								permissions.decision(scope, keyOf(item)) === undefined,
						),
					] as const;
					const answer = yield* open(asked);
					if (
						answer.kind === "cancel" ||
						!input.current() ||
						!consented() ||
						decision() !== undefined
					) {
						return denied;
					}
					if (
						!asked.every((item) => permissions.decide(scope, keyOf(item), answer.kind === "allow"))
					) {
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
	const allowData = () => {
		const asked = new Set(waiting.map((row) => row.installationId));
		const installations = catalog
			.filter((row) => asked.has(row.installationId))
			.map(({ activationId, installationId }) => ({ activationId, installationId }));
		if (Arr.isArrayNonEmpty(installations)) {
			dataAccess.set({ installations, allowed: true });
		}
	};
	const error =
		failed || dataAccess.isError ? (
			<StatusMessage tone="error">{t(kernelMessage("client.permissions.error"))}</StatusMessage>
		) : null;
	const consent = {
		error,
		disabled: !input.active,
		pending: dataAccess.isPending,
		onAllow: () => (preview ? setAcceptedPreview(identity.compositionHash) : allowData()),
		plugins: waiting.map(({ pluginId }) => {
			const row = catalog.find((item) => item.pluginId === pluginId);
			return {
				id: pluginId,
				icon: row?.icon ?? "puzzle",
				name: t(row?.name ?? kernelMessage("client.permissions.draft")),
			};
		}),
	};
	let review: ReactNode = null;
	if (!consented()) {
		review =
			input.embedded === "inline" ? (
				<HomeDataConsent
					{...consent}
					onDecline={() => permissions.decide(scope, DATA_ACCESS_ASKED, true)}
					open={
						allowedInstallations(catalog).size === 0 &&
						permissions.decision(scope, DATA_ACCESS_ASKED) === undefined
					}
				/>
			) : (
				<PluginDataConsent
					{...consent}
					draft={preview}
					onDecline={input.embedded === undefined ? input.decline : undefined}
				/>
			);
	}
	const dismiss = () => session?.complete({ kind: "deny" });
	const dialog =
		owner && session && input.active ? (
			<Dialog
				size="sm"
				onClose={dismiss}
				closeButton={false}
				closeLabel={t(kernelMessage("common.action.close"))}
				title={t(capabilitiesQuestion(session.request, t(owner.name)))}
				description={
					session.request.length === 1 ? t(capabilityDetails[session.request[0]]) : undefined
				}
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
				{session.request.length === 1 ? undefined : (
					<ul className="grid gap-3 text-body text-text">
						{session.request.map((capability) => (
							<li key={capability}>
								<p className="font-medium">{t(clientCapabilityLabels[capability])}</p>
								<p className="text-label text-text-muted">{t(capabilityDetails[capability])}</p>
							</li>
						))}
					</ul>
				)}
			</Dialog>
		) : (
			error
		);
	return { review, dialog, authorize };
}
