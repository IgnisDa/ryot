import { Capacitor } from "@capacitor/core";
import type { ContractRequest, ContractSuccess } from "@ryot-io/contract/client";
import { usageCountries } from "@ryot-io/contract/modules/account/contract";
import { formatDisplayText } from "@ryot-io/i18n/format";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button, Dialog, Field, FieldMessage, Select } from "@ryot-io/plugin-ui-sdk";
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

import { AccountApi } from "#/api/account";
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
			<PrivacyLink />
			{controls && (
				<>
					<h3>{t(kernelMessage("client.usage.title"))}</h3>
					{controls}
				</>
			)}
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
	const api = runtime.runSync(AccountApi);
	const [status, setStatus] = useState<Status>(null);
	const [dismissed, dismiss] = useState(false);
	const [saving, setSaving] = useState(false);
	const [failed, setFailed] = useState(false);
	const [unavailable, setUnavailable] = useState(false);
	const refresh = useCallback(() => {
		if (!enabled) {
			return;
		}
		runtime.runFork(
			api.usage(scope, { kind: "status" }).pipe(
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
				api
					.usage(scope, {
						action,
						detail,
						destination,
						kind: "signal",
						release: import.meta.env.RYOT_VERSION,
						platform: platform === "ios" || platform === "android" ? platform : "web",
					})
					.pipe(Effect.ignore),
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
	const save = useCallback(
		(allowed: boolean, country: null | string) => {
			if (!status) {
				return;
			}
			setSaving(true);
			setFailed(false);
			runtime.runFork(
				api
					.usage(scope, { allowed, country, kind: "choose", destination: status.destination })
					.pipe(
						Effect.match({
							onFailure: () => {
								setFailed(true);
								setSaving(false);
							},
							onSuccess: (value) => {
								setStatus(value);
								setSaving(false);
							},
						}),
					),
			);
		},
		[runtime, api, scope, status],
	);
	const form = useMemo(
		() =>
			enabled && status ? (
				<UsageForm
					save={save}
					status={status}
					failed={failed}
					saving={saving}
					key={`${status.destination}-${status.country ?? ""}`}
				/>
			) : null,
		[enabled, status, save, failed, saving],
	);
	const prompt = enabled && status?.allowed === null && !dismissed;
	const controls = useMemo(() => {
		if (unavailable) {
			return <Button onClick={refresh}>{t(kernelMessage("common.action.try-again"))}</Button>;
		}
		return prompt ? null : form;
	}, [unavailable, prompt, form, t, refresh]);
	return (
		<Tracking value={track}>
			<Controls value={controls}>
				{children}
				{prompt && (
					<Dialog
						onClose={() => dismiss(true)}
						title={t(kernelMessage("client.usage.title"))}
						closeLabel={t(kernelMessage("common.action.close"))}
					>
						<div className="ui-stack">
							{form}
							<PrivacyLink />
						</div>
					</Dialog>
				)}
			</Controls>
		</Tracking>
	);
}
function UsageForm({
	save,
	status,
	saving,
	failed,
}: {
	saving: boolean;
	failed: boolean;
	status: NonNullable<Status>;
	save: (allowed: boolean, country: null | string) => void;
}) {
	const t = useT();
	const [country, setCountry] = useState(status.country ?? "");
	const { compareText, displayNames } = useFormatters();
	const names = displayNames({ type: "region" });
	return (
		<div className="ui-stack">
			<p className="wrap-anywhere">
				{t(kernelMessage("client.usage.recipient", { recipient: status.recipient }))}
			</p>
			<ul className="list-disc ps-5 text-body">
				<li>{t(kernelMessage("client.usage.activity"))}</li>
				<li>{t(kernelMessage("client.usage.features"))}</li>
			</ul>
			<p>{t(kernelMessage("client.usage.warning"))}</p>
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
								.map((value) => ({ value, label: formatDisplayText(t, names.of(value) ?? value) }))
								.sort((a, b) => compareText(a.label, b.label)),
						]}
					/>
				)}
			</Field>
			{failed && <FieldMessage>{t(kernelMessage("client.usage.failed"))}</FieldMessage>}
			<div className="flex flex-wrap gap-2">
				{(!status.allowed || country !== (status.country ?? "")) && (
					<Button disabled={saving} onClick={() => save(true, country || null)}>
						{status.allowed
							? t(kernelMessage("common.action.save"))
							: t(kernelMessage("client.usage.allow"))}
					</Button>
				)}
				{status.allowed !== false && (
					<Button disabled={saving} variant="secondary" onClick={() => save(false, null)}>
						{status.allowed
							? t(kernelMessage("client.usage.withdraw"))
							: t(kernelMessage("client.usage.decline"))}
					</Button>
				)}
			</div>
		</div>
	);
}
