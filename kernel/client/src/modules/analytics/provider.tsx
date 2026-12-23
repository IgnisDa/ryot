import { Capacitor } from "@capacitor/core";
import type { ContractRequest, ContractSuccess } from "@ryot-io/contract/client";
import { usageCountries } from "@ryot-io/contract/modules/account/contract";
import { formatDisplayText } from "@ryot-io/i18n/format";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button, Dialog, Field, FieldMessage, Row, RowGroup, Select } from "@ryot-io/plugin-ui-sdk";
import { useRouterState } from "@tanstack/react-router";
import { Effect } from "effect";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useState,
} from "react";

import { AuthenticatedApi, bindAuthenticatedGroup } from "#/api/authenticated";
import type { ApiScope } from "#/api/scope";
import { SettingsSection } from "#/modules/settings/settings-section";
import type { ClientRuntime } from "#/runtime";

import { PrivacyLink } from "./privacy-link";

type Status = ContractSuccess<"account", "usage">;
type Track = (action: Signal["action"], detail?: string) => void;
type Signal = Extract<ContractRequest<"account", "usage">["payload"], { kind: "signal" }>;
const Tracking = createContext<Track>(() => undefined);
const Controls = createContext<ReactNode>(null);
export const useTrackEvent = () => useContext(Tracking);

export function UsageSettings() {
	const t = useT();
	const controls = useContext(Controls);
	return (
		<SettingsSection title={t(kernelMessage("client.usage.privacy"))}>
			<RowGroup>
				{controls}
				<Row title={<PrivacyLink />} />
			</RowGroup>
		</SettingsSection>
	);
}

export function AnalyticsProvider({
	scope,
	runtime,
	enabled,
	children,
}: {
	scope: ApiScope;
	enabled: boolean;
	children: ReactNode;
	runtime: ClientRuntime;
}) {
	const t = useT();
	const api = runtime.runSync(AuthenticatedApi);
	const [status, setStatus] = useState<Status>(null);
	const [dialog, setDialog] = useState<"auto" | "open" | "closed">("auto");
	const [saving, setSaving] = useState(false);
	const [failed, setFailed] = useState(false);
	const [unavailable, setUnavailable] = useState(false);
	const refresh = useCallback(() => {
		if (!enabled) {
			return;
		}
		runtime.runFork(
			bindAuthenticatedGroup(api, "account")(scope, (group) =>
				group.usage({ payload: { kind: "status" } }),
			).pipe(
				Effect.match({
					onFailure: () => setUnavailable(true),
					onSuccess: (value) => {
						setStatus(value);
						setUnavailable(false);
					},
				}),
			),
		);
	}, [api, scope, enabled, runtime]);
	useEffect(() => {
		refresh();
		window.addEventListener("focus", refresh);
		return () => window.removeEventListener("focus", refresh);
	}, [refresh]);
	const destination = enabled && status?.allowed ? status.destination : undefined;
	const track = useCallback<Track>(
		(action, detail) => {
			if (!destination) {
				return;
			}
			const platform = Capacitor.getPlatform();
			runtime.runFork(
				bindAuthenticatedGroup(api, "account")(scope, (group) =>
					group.usage({
						payload: {
							action,
							detail,
							destination,
							kind: "signal",
							release: import.meta.env.RYOT_VERSION,
							platform: platform === "ios" || platform === "android" ? platform : "web",
						},
					}),
				).pipe(Effect.ignore),
			);
		},
		[api, runtime, scope, destination],
	);
	const plugin = useRouterState({
		select: (state) => {
			const params = state.matches.at(-1)?.params;
			return params && "publisher" in params && "name" in params
				? `${params.publisher}/${params.name}`
				: undefined;
		},
	});
	useEffect(() => {
		if (!destination) {
			return undefined;
		}
		const active = () => {
			if (!document.hidden) {
				track(plugin ? "plugin" : "active", plugin);
			}
		};
		active();
		document.addEventListener("visibilitychange", active);
		return () => document.removeEventListener("visibilitychange", active);
	}, [destination, track, plugin]);
	const save = (allowed: boolean, country: null | string) => {
		if (!status) {
			return;
		}
		setSaving(true);
		setFailed(false);
		runtime.runFork(
			bindAuthenticatedGroup(api, "account")(scope, (group) =>
				group.usage({
					payload: { allowed, country, kind: "choose", destination: status.destination },
				}),
			).pipe(
				Effect.match({
					onFailure: () => {
						setFailed(true);
						setSaving(false);
					},
					onSuccess: (value) => {
						setStatus(value);
						setDialog("closed");
						setSaving(false);
					},
				}),
			),
		);
	};
	const controls = useMemo(() => {
		if (!enabled || (!status && !unavailable)) {
			return null;
		}
		return (
			<Row
				title={t(kernelMessage("client.usage.label"))}
				description={
					unavailable
						? undefined
						: t(
								status?.allowed
									? kernelMessage("client.usage.on")
									: kernelMessage("client.usage.off"),
							)
				}
				trailing={
					<Button variant="secondary" onClick={unavailable ? refresh : () => setDialog("open")}>
						{t(
							unavailable
								? kernelMessage("common.action.try-again")
								: kernelMessage("client.usage.manage"),
						)}
					</Button>
				}
			/>
		);
	}, [enabled, status, unavailable, t, refresh]);
	const show = dialog === "open" || (dialog === "auto" && status?.allowed === null);
	return (
		<Tracking value={track}>
			<Controls value={controls}>{children}</Controls>
			{enabled && show && status && (
				<UsageDialog
					save={save}
					status={status}
					saving={saving}
					failed={failed}
					key={`${status.destination}-${status.country ?? ""}`}
					onClose={() => {
						setDialog("closed");
						setFailed(false);
					}}
				/>
			)}
		</Tracking>
	);
}

function UsageDialog({
	save,
	status,
	saving,
	failed,
	onClose,
}: {
	saving: boolean;
	failed: boolean;
	onClose: () => void;
	status: NonNullable<Status>;
	save: (allowed: boolean, country: null | string) => void;
}) {
	const t = useT();
	const [country, setCountry] = useState(status.country ?? "");
	const { compareText, displayNames } = useFormatters();
	const names = displayNames({ type: "region" });
	return (
		<Dialog
			onClose={onClose}
			closeLabel={t(kernelMessage("common.action.close"))}
			title={t(
				status.allowed ? kernelMessage("client.usage.label") : kernelMessage("client.usage.title"),
			)}
			footer={
				<>
					{status.allowed !== false && (
						<Button disabled={saving} variant="secondary" onClick={() => save(false, null)}>
							{status.allowed
								? t(kernelMessage("client.usage.withdraw"))
								: t(kernelMessage("client.usage.decline"))}
						</Button>
					)}
					{(!status.allowed || country !== (status.country ?? "")) && (
						<Button disabled={saving} onClick={() => save(true, country || null)}>
							{status.allowed
								? t(kernelMessage("common.action.save"))
								: t(kernelMessage("client.usage.allow"))}
						</Button>
					)}
				</>
			}
		>
			<div className="flex flex-col items-start gap-3">
				<p className="wrap-anywhere text-body">
					{t(kernelMessage("client.usage.recipient", { recipient: status.recipient }))}
				</p>
				<ul className="list-disc space-y-1 ps-5 text-body text-text-muted">
					<li>{t(kernelMessage("client.usage.activity"))}</li>
					<li>{t(kernelMessage("client.usage.features"))}</li>
				</ul>
				<p className="text-label text-text-muted">{t(kernelMessage("client.usage.warning"))}</p>
				<PrivacyLink />
				<div className="w-full">
					<Field label={t(kernelMessage("client.usage.country"))}>
						{(control) => (
							<Select
								id={control.id}
								value={country}
								onChange={setCountry}
								label={t(kernelMessage("client.usage.country"))}
								choices={[
									{ value: "", label: t(kernelMessage("common.value.none")) },
									...usageCountries
										.map((value) => ({
											value,
											label: formatDisplayText(t, names.of(value) ?? value),
										}))
										.sort((a, b) => compareText(a.label, b.label)),
								]}
							/>
						)}
					</Field>
				</div>
				{failed && <FieldMessage>{t(kernelMessage("client.usage.failed"))}</FieldMessage>}
			</div>
		</Dialog>
	);
}
