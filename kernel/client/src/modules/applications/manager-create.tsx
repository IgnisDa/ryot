import type { AppProfile, AppSettings } from "@ryot-io/contract/modules/applications/profiles";
import type { ApplicationDestination } from "@ryot-io/contract/modules/applications/schemas";
import { formatDisplayText } from "@ryot-io/i18n/format";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button, Dialog, Field, RadioList, Select, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import { type RefObject, useState } from "react";

import { ASSISTANT_NAME } from "#/modules/assistant/presentation";
import { useEdge } from "#/modules/shell/authenticated-shell-context";

import { type ChangeApp, useAppChange } from "./manager-change";
import { AppSettingsFields, namedChoice } from "./manager-editor";

type Origin = "copy" | "empty" | "tracker";

const originLabels = {
	copy: kernelMessage("client.apps.from.copy"),
	empty: kernelMessage("client.apps.from.empty"),
	tracker: kernelMessage("client.apps.from.tracker"),
} as const;

const blank: AppSettings = {
	name: "",
	rule: null,
	start: "home",
	readOnly: false,
	theme: "inherit",
};

export function CreateApp(props: {
	readonly change: ChangeApp;
	readonly onClose: () => void;
	readonly apps: readonly AppProfile[];
	readonly onCreated: (id: string) => void;
	readonly trackers: readonly ApplicationDestination[];
	readonly triggerRef: RefObject<null | HTMLButtonElement>;
}) {
	const t = useT();
	const edge = useEdge();
	const create = useAppChange(props.change, "client.apps.create-failed");
	const [origin, setOrigin] = useState<Origin>("empty");
	const [settings, setSettings] = useState(blank);
	const [tracker, setTracker] = useState(props.trackers[0]?.key ?? "");
	const [copyFrom, setCopyFrom] = useState(props.apps[0]?.id ?? "");
	const name = settings.name.trim();
	const source = props.apps.find((app) => app.id === copyFrom);
	const ready =
		name !== "" &&
		(origin !== "tracker" || tracker !== "") &&
		(origin !== "copy" || source !== undefined);
	const submit = () =>
		create.submit(
			{
				kind: "create",
				id: createUuid(),
				settings: { ...settings, name },
				tracker: origin === "tracker" ? tracker : null,
				copyFrom: origin === "copy" && source !== undefined ? source.id : null,
			},
			(result) => props.onCreated(result.id),
		);
	const origins: readonly Origin[] =
		props.trackers.length === 0 ? ["empty", "copy"] : ["empty", "tracker", "copy"];
	const options = origins.map((value) => ({ value, label: t(originLabels[value]) }));
	return (
		<Dialog
			onClose={props.onClose}
			triggerRef={props.triggerRef}
			title={t(kernelMessage("client.apps.new"))}
			placement={edge.compact ? "sheet" : "center"}
			closeLabel={t(kernelMessage("common.action.close"))}
			footer={
				<>
					<Button variant="secondary" onClick={props.onClose} disabled={create.pending}>
						{t(kernelMessage("common.action.cancel"))}
					</Button>
					<Button onClick={submit} disabled={!ready} loading={create.pending}>
						{t(kernelMessage("client.apps.create"))}
					</Button>
				</>
			}
		>
			<form
				className="grid gap-4"
				onSubmit={(event) => {
					event.preventDefault();
					if (ready && !create.pending) {
						submit();
					}
				}}
			>
				<div className="grid gap-2">
					<span className="text-label font-medium text-text">
						{t(kernelMessage("client.apps.from"))}
					</span>
					<RadioList
						value={origin}
						options={options}
						onChange={setOrigin}
						label={t(kernelMessage("client.apps.from"))}
					/>
				</div>
				{origin === "empty" ? (
					<p className="text-label text-text-muted">
						{t(kernelMessage("client.apps.from.empty-detail", { assistant: ASSISTANT_NAME }))}
					</p>
				) : null}
				{origin === "tracker" ? (
					<Field label={t(kernelMessage("client.apps.from.tracker-field"))}>
						{(control) => (
							<Select
								id={control.id}
								value={tracker}
								onChange={setTracker}
								label={t(kernelMessage("client.apps.from.tracker-field"))}
								choices={props.trackers.map((destination) => ({
									value: destination.key,
									label: formatDisplayText(t, destination.name),
								}))}
							/>
						)}
					</Field>
				) : null}
				{origin === "copy" ? (
					<Field
						label={t(kernelMessage("client.apps.from.copy-field"))}
						hint={t(kernelMessage("client.apps.from.copy-detail"))}
					>
						{(control) => (
							<Select
								id={control.id}
								value={copyFrom}
								onChange={setCopyFrom}
								aria-describedby={control["aria-describedby"]}
								label={t(kernelMessage("client.apps.from.copy-field"))}
								choices={props.apps.map((app) => namedChoice(app.id, app.name))}
							/>
						)}
					</Field>
				) : null}
				<AppSettingsFields
					disabled={false}
					settings={settings}
					onChange={(patch) => setSettings({ ...settings, ...patch })}
				/>
				{create.failure === null ? null : (
					<StatusMessage tone="error">
						{t(
							create.failure.kind === "failed"
								? create.failure.reason
								: kernelMessage("client.apps.create-failed"),
						)}
					</StatusMessage>
				)}
			</form>
		</Dialog>
	);
}
