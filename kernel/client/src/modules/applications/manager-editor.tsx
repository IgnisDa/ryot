import type { AppProfile, AppSettings } from "@ryot-io/contract/modules/applications/profiles";
import type { SavedQuestion } from "@ryot-io/contract/modules/applications/questions";
import { useT } from "@ryot-io/i18n/react";
import { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	Button,
	CopyField,
	DestructiveConfirmation,
	Dialog,
	Disclosure,
	DisclosurePanel,
	DisclosureTrigger,
	Field,
	RowGroup,
	SegmentedControl,
	Select,
	StatusMessage,
	SwitchRow,
	TextField,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { useRef, useState } from "react";

import { useShareAction } from "#/modules/device/share";
import { useEdge } from "#/modules/shell/authenticated-shell-context";

import { type ChangeApp, useAppChange } from "./manager-change";

const NAME_LIMIT = 120;

const NO_RULE = ":none";
const KEPT_RULE = ":kept";

const settingsOf = (app: AppProfile): AppSettings => ({
	name: app.name,
	rule: app.rule,
	theme: app.theme,
	start: app.start,
	readOnly: app.readOnly,
});

const themes = ["inherit", "system", "light", "dark"] as const;

const themeLabels = {
	dark: kernelMessage("client.apps.theme.dark"),
	light: kernelMessage("client.apps.theme.light"),
	system: kernelMessage("client.apps.theme.system"),
	inherit: kernelMessage("client.apps.theme.inherit"),
} as const;

const starts = ["home", "session", "photos"] as const;

const startLabels = {
	home: kernelMessage("client.apps.start.home"),
	photos: kernelMessage("client.apps.start.photos"),
	session: kernelMessage("client.apps.start.session"),
} as const;

const deleteDetail = (app: AppProfile) =>
	app.templateSource === undefined
		? "client.apps.delete-detail"
		: "client.template-export.delete-detail";

export const namedChoice = (value: string, name: string) => ({ value, label: Text(name) });

const launchUrl = (href: string) => new URL(href, window.location.href).toString();

export function AppLaunch(props: { readonly href: string; readonly name: string }) {
	const t = useT();
	const shareAction = useShareAction();
	const url = launchUrl(props.href);
	return (
		<section className="grid gap-3">
			<CopyField
				value={url}
				href={props.href}
				label={t(kernelMessage("client.apps.link"))}
				hint={t(kernelMessage("client.apps.link-hint"))}
				action={shareAction({ url, title: props.name })}
			/>
			<Disclosure>
				<DisclosureTrigger variant="inline" className="text-label font-medium text-text">
					{t(kernelMessage("client.apps.home-screen"))}
				</DisclosureTrigger>
				<DisclosurePanel>
					<ul className="grid gap-1.5 pt-2 text-label text-text-muted">
						<li>{t(kernelMessage("client.apps.home-screen.apple"))}</li>
						<li>{t(kernelMessage("client.apps.home-screen.android"))}</li>
					</ul>
				</DisclosurePanel>
			</Disclosure>
		</section>
	);
}

export function AppSettingsFields(props: {
	readonly disabled: boolean;
	readonly settings: AppSettings;
	readonly onChange: (patch: Partial<AppSettings>) => void;
}) {
	const t = useT();
	return (
		<>
			<Field label={t(kernelMessage("client.apps.name"))}>
				{(control) => (
					<TextField
						{...control}
						maxLength={NAME_LIMIT}
						disabled={props.disabled}
						value={props.settings.name}
						onChange={(event) => props.onChange({ name: event.target.value })}
					/>
				)}
			</Field>
			<Field label={t(kernelMessage("client.apps.theme"))}>
				{(control) => (
					<Select
						id={control.id}
						disabled={props.disabled}
						value={props.settings.theme}
						label={t(kernelMessage("client.apps.theme"))}
						onChange={(theme) => props.onChange({ theme })}
						choices={themes.map((theme) => ({ value: theme, label: t(themeLabels[theme]) }))}
					/>
				)}
			</Field>
			<div className="grid gap-1.5">
				<span className="text-label font-medium text-text">
					{t(kernelMessage("client.apps.start"))}
				</span>
				<SegmentedControl
					fill
					value={props.settings.start}
					label={t(kernelMessage("client.apps.start"))}
					onChange={(start) => props.onChange({ start })}
					options={starts.map((start) => ({
						value: start,
						disabled: props.disabled,
						label: t(startLabels[start]),
						content: t(startLabels[start]),
					}))}
				/>
			</div>
		</>
	);
}

export function AppEditor(props: {
	readonly app: AppProfile;
	readonly change: ChangeApp;
	readonly disabled: boolean;
	readonly launchHref: string;
	readonly reload: () => void;
	readonly defaultName: string;
	readonly onClose: () => void;
	readonly questions: readonly SavedQuestion[];
}) {
	const t = useT();
	const edge = useEdge();
	const { app } = props;
	const save = useAppChange(props.change, "client.apps.save-failed");
	const [draft, setDraft] = useState<null | AppSettings>(null);
	const [revision, setRevision] = useState(app.revision);
	const settings = draft ?? settingsOf(app);
	const name = settings.name.trim();
	const update = (patch: Partial<AppSettings>) => {
		if (draft === null) {
			setRevision(app.revision);
		}
		setDraft({ ...settings, ...patch });
	};
	const submit = () =>
		save.submit(
			{
				id: app.id,
				kind: "update",
				settings: { ...settings, name },
				revision: draft === null ? app.revision : revision,
			},
			props.onClose,
		);
	const useLatest = () => {
		props.reload();
		save.reset();
		setDraft(null);
	};
	return (
		<Dialog
			size="lg"
			onClose={props.onClose}
			placement={edge.compact ? "sheet" : "center"}
			title={t(kernelMessage("client.apps.edit-title"))}
			closeLabel={t(kernelMessage("common.action.close"))}
			footer={
				props.disabled ? undefined : (
					<>
						<Button variant="secondary" onClick={props.onClose} disabled={save.pending}>
							{t(kernelMessage("common.action.cancel"))}
						</Button>
						<Button
							onClick={submit}
							loading={save.pending}
							disabled={draft === null || name === ""}
						>
							{t(kernelMessage("common.action.save"))}
						</Button>
					</>
				)
			}
		>
			<div className="grid gap-6">
				<form
					className="grid gap-4"
					onSubmit={(event) => {
						event.preventDefault();
						if (!props.disabled && draft !== null && name !== "" && !save.pending) {
							submit();
						}
					}}
				>
					<AppSettingsFields onChange={update} settings={settings} disabled={props.disabled} />
					<RowGroup>
						<SwitchRow
							checked={settings.readOnly}
							disabled={props.disabled || app.isDefault}
							onChange={(readOnly) => update({ readOnly })}
							title={t(kernelMessage("client.apps.read-only"))}
							description={t(
								app.isDefault
									? kernelMessage("client.apps.read-only.default")
									: kernelMessage("client.apps.read-only.detail", { name: props.defaultName }),
							)}
						/>
					</RowGroup>
					<RuleField
						rule={settings.rule}
						disabled={props.disabled}
						questions={props.questions}
						onChange={(rule) => update({ rule })}
					/>
					{save.failure?.kind === "changed" ? (
						<StatusMessage
							tone="error"
							action={{ onClick: useLatest, label: t(kernelMessage("client.apps.use-latest")) }}
						>
							{t(kernelMessage("client.apps.changed"))}
						</StatusMessage>
					) : null}
					{save.failure?.kind === "failed" ? (
						<StatusMessage tone="error">{t(save.failure.reason)}</StatusMessage>
					) : null}
				</form>
				<AppLaunch name={app.name} href={props.launchHref} />
				{props.disabled || app.isDefault ? null : (
					<div>
						<DeleteApp
							app={app}
							change={props.change}
							onDeleted={props.onClose}
							defaultName={props.defaultName}
						/>
					</div>
				)}
			</div>
		</Dialog>
	);
}

function DeleteApp(props: {
	readonly app: AppProfile;
	readonly change: ChangeApp;
	readonly defaultName: string;
	readonly onDeleted: () => void;
}) {
	const t = useT();
	const remove = useAppChange(props.change, "client.apps.delete-failed");
	const triggerRef = useRef<HTMLButtonElement>(null);
	const [confirming, setConfirming] = useState(false);
	const close = () => {
		remove.reset();
		setConfirming(false);
	};
	let errorMessage: Text | undefined;
	if (remove.failure?.kind === "changed") {
		errorMessage = t(kernelMessage("client.apps.changed"));
	} else if (remove.failure?.kind === "failed") {
		errorMessage = t(remove.failure.reason);
	}
	return (
		<>
			<Button ref={triggerRef} variant="dangerGhost" onClick={() => setConfirming(true)}>
				<AppIcon name="trash-2" />
				{t(kernelMessage("client.apps.delete"))}
			</Button>
			{confirming ? (
				<DestructiveConfirmation
					onClose={close}
					triggerRef={triggerRef}
					pending={remove.pending}
					errorMessage={errorMessage}
					actionLabel={t(kernelMessage("common.action.delete"))}
					title={t(kernelMessage("client.apps.delete-title", { name: props.app.name }))}
					detail={t(kernelMessage(deleteDetail(props.app), { name: props.defaultName }))}
					onConfirm={() =>
						remove.submit(
							{ kind: "remove", id: props.app.id, revision: props.app.revision },
							props.onDeleted,
						)
					}
				/>
			) : null}
		</>
	);
}

function RuleField(props: {
	readonly disabled: boolean;
	readonly rule: AppSettings["rule"];
	readonly questions: readonly SavedQuestion[];
	readonly onChange: (rule: AppSettings["rule"]) => void;
}) {
	const t = useT();
	const { rule } = props;
	const match =
		rule === null
			? undefined
			: props.questions.find(
					(saved) => stableStringify(saved.question) === stableStringify(rule.question),
				);
	let value = NO_RULE;
	if (rule !== null) {
		value = match?.id ?? KEPT_RULE;
	}
	const choices = [
		{ value: NO_RULE, label: t(kernelMessage("client.apps.rule.none")) },
		...(rule !== null && match === undefined ? [namedChoice(KEPT_RULE, rule.name)] : []),
		...props.questions.map((saved) => namedChoice(saved.id, saved.name)),
	];
	const choose = (next: string) => {
		if (next === KEPT_RULE) {
			return;
		}
		const saved = props.questions.find((question) => question.id === next);
		props.onChange(saved === undefined ? null : { name: saved.name, question: saved.question });
	};
	return (
		<Field
			label={t(kernelMessage("client.apps.rule"))}
			hint={t(
				kernelMessage(
					props.questions.length === 0 && rule === null
						? "client.apps.rule.empty"
						: "client.apps.rule.detail",
				),
			)}
		>
			{(control) => (
				<Select
					value={value}
					id={control.id}
					choices={choices}
					onChange={choose}
					label={t(kernelMessage("client.apps.rule"))}
					aria-describedby={control["aria-describedby"]}
					disabled={props.disabled || choices.length === 1}
				/>
			)}
		</Field>
	);
}
