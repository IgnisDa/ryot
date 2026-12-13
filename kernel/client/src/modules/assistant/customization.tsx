import {
	type Customization,
	CustomizationProposal,
	type HomeLayout,
} from "@ryot-io/contract/modules/applications/schemas";
import type { ApprovalTarget } from "@ryot-io/contract/schema/approval";
import { kernelCapabilityId } from "@ryot-io/contract/schema/capability";
import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Field, TextField } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { Option, Schema } from "effect";
import { type ReactNode, useId, useState } from "react";

import type { HomeList, HomeSection } from "#/modules/home/layout";
import { PresetFields } from "#/modules/trackers/preset-fields";
import { DEFAULT_PRESET_ID } from "#/modules/trackers/records-presets";

import { ASSISTANT_NAME } from "./presentation";

const decodeProposal = Schema.decodeUnknownOption(CustomizationProposal);

const applyCustomizationId = kernelCapabilityId("application.customize.apply");

export const customizationApproval = (
	target: ApprovalTarget,
	input: unknown,
): null | "unreadable" | CustomizationProposal => {
	if (
		target.kind !== "capability" ||
		target.capability.source.kind !== "kernel" ||
		target.capability.id !== applyCustomizationId
	) {
		return null;
	}
	return Option.getOrElse(decodeProposal(input), () => "unreadable" as const);
};

const changeIcons = {
	unpin: "minus",
	layout: "grid",
	fields: "plus",
	pin: "bookmark",
	undo: "rotate-ccw",
	shortcutAdd: "zap",
	formRemove: "minus",
	form: "clipboard-list",
	shortcutRemove: "minus",
} as const;

const changeKind = (change: Customization): keyof typeof changeIcons => {
	if (change.kind === "shortcut") {
		return change.remove ? "shortcutRemove" : "shortcutAdd";
	}
	if (change.kind === "pin") {
		return change.pinned ? "pin" : "unpin";
	}
	if (change.kind === "form") {
		return change.remove ? "formRemove" : "form";
	}
	return change.kind;
};

const tracksTracker = (change: Customization, title: string) =>
	change.kind === "fields" || change.kind === "form" || (change.kind === "undo" && title !== "");

const sectionLabels = {
	pages: kernelMessage("client.home.pages"),
	actions: kernelMessage("client.home.pinned"),
	shortcuts: kernelMessage("client.home.shortcuts"),
	summaries: kernelMessage("client.home.summaries"),
} satisfies Record<HomeSection, Message>;

const modeLabels = {
	empty: kernelMessage("client.home.layout.empty"),
	focused: kernelMessage("client.home.layout.focused"),
	journal: kernelMessage("client.home.layout.journal"),
} satisfies Record<HomeLayout["mode"], Message>;

type Named = { readonly key: string; readonly name: string };

const LISTS: readonly HomeList[] = ["actions", "summaries", "pages"];

export function CustomizationChangeSummary(props: { readonly proposal: CustomizationProposal }) {
	const t = useT();
	const { proposal } = props;
	const { change } = proposal;
	const kind = changeKind(change);
	return (
		<div className="grid min-w-0 gap-3">
			<div className="grid gap-1">
				<p className="flex items-center gap-1.5 text-label text-text-muted">
					<AppIcon size="xs" name={changeIcons[kind]} className="text-text-subtle" />
					{t(kernelMessage("client.assistant.customization.change", { change: kind }))}
				</p>
				<p className="wrap-break-word font-medium text-text">
					{proposal.title === "" ? t(kernelMessage("client.shell.home")) : proposal.title}
				</p>
			</div>
			<ChangeDetails proposal={proposal} />
			<ChangeSample proposal={proposal} />
			<div className="grid gap-1 border-t border-border pt-3 text-micro text-text-subtle">
				<p className="flex items-center gap-2">
					<AppIcon size="xs" name="house" className="shrink-0" />
					{t(
						kernelMessage("client.assistant.customization.scope", {
							scope: tracksTracker(change, proposal.title) ? "tracker" : "home",
						}),
					)}
				</p>
				<p className="flex items-center gap-2">
					<AppIcon size="xs" name="lock" className="shrink-0" />
					{t(kernelMessage("client.assistant.customization.unaffected", { name: ASSISTANT_NAME }))}
				</p>
			</div>
		</div>
	);
}

function Details(props: { readonly children: ReactNode }) {
	return (
		<dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-2 text-label">
			{props.children}
		</dl>
	);
}

function DetailRow(props: { readonly label: string; readonly children: ReactNode }) {
	return (
		<>
			<dt className="text-text-muted">{props.label}</dt>
			<dd className="min-w-0 wrap-break-word text-text">{props.children}</dd>
		</>
	);
}

function Names(props: { readonly names: readonly Named[] }) {
	return (
		<ol className="flex flex-wrap gap-1.5">
			{props.names.map(({ key, name }) => (
				<li
					key={key}
					className="flex min-h-6 max-w-full items-center rounded-pill bg-surface-2 px-2.5 py-0.5"
				>
					<span className="min-w-0 wrap-break-word">{name}</span>
				</li>
			))}
		</ol>
	);
}

function ListedNames(props: {
	readonly names: readonly string[];
	readonly keys: null | readonly string[];
}) {
	const t = useT();
	const { keys } = props;
	if (keys === null) {
		return (
			<span className="text-text-muted">
				{t(kernelMessage("client.assistant.customization.suggested"))}
			</span>
		);
	}
	if (keys.length === 0) {
		return (
			<span className="text-text-muted">
				{t(kernelMessage("client.assistant.customization.none"))}
			</span>
		);
	}
	return <Names names={keys.map((key, index) => ({ key, name: props.names[index] ?? "" }))} />;
}

function ChangeDetails(props: { readonly proposal: CustomizationProposal }) {
	const t = useT();
	const { proposal } = props;
	const { change } = proposal;
	if (change.kind === "shortcut") {
		return proposal.unit === null ? null : (
			<Details>
				<DetailRow label={t(kernelMessage("client.assistant.customization.unit"))}>
					{proposal.unit}
				</DetailRow>
			</Details>
		);
	}
	if (change.kind === "form") {
		return (
			<Details>
				<DetailRow label={t(kernelMessage("client.home.add.preset"))}>
					{change.preset.id === DEFAULT_PRESET_ID
						? t(kernelMessage("client.records.form.default"))
						: change.preset.name}
				</DetailRow>
			</Details>
		);
	}
	if (change.kind !== "layout") {
		return null;
	}
	const { layout } = change;
	const { sections } = layout;
	return (
		<Details>
			<DetailRow label={t(kernelMessage("client.home.layout.mode"))}>
				{t(modeLabels[layout.mode])}
			</DetailRow>
			<DetailRow label={t(kernelMessage("client.home.layout.sections"))}>
				{sections.length === 0 ? (
					t(kernelMessage("client.home.layout.sections.none"))
				) : (
					<Names
						names={sections.map((section) => ({ key: section, name: t(sectionLabels[section]) }))}
					/>
				)}
			</DetailRow>
			{LISTS.map((list) => (
				<DetailRow key={list} label={t(sectionLabels[list])}>
					<ListedNames keys={layout[list]} names={proposal[list]} />
				</DetailRow>
			))}
		</Details>
	);
}

const ignoreSample = () => undefined;

function SampleSection(props: { readonly children: ReactNode }) {
	const t = useT();
	const headingId = useId();
	return (
		<section aria-labelledby={headingId} className="grid gap-3 border-t border-border pt-3">
			<div className="grid gap-0.5">
				<h4 id={headingId} className="text-label font-semibold text-text-muted">
					{t(kernelMessage("client.assistant.customization.sample"))}
				</h4>
				<p className="text-micro text-text-subtle">
					{t(kernelMessage("client.assistant.customization.sample-hint"))}
				</p>
			</div>
			<div className="rounded-md bg-bg p-3">{props.children}</div>
		</section>
	);
}

function SampleNumber(props: { readonly title: string; readonly unit: null | string }) {
	const [value, setValue] = useState("");
	return (
		<Field label={props.title}>
			{(control) => (
				<div className="flex min-w-0 items-center gap-2">
					<TextField
						{...control}
						type="text"
						value={value}
						autoComplete="off"
						inputMode="decimal"
						className="w-full min-w-0 flex-1 tabular-nums"
						onChange={(event) => setValue(event.currentTarget.value)}
					/>
					{props.unit === null ? null : (
						<span className="shrink-0 text-body text-text-muted">{props.unit}</span>
					)}
				</div>
			)}
		</Field>
	);
}

function ChangeSample(props: { readonly proposal: CustomizationProposal }) {
	const { unit, title, change } = props.proposal;
	if (change.kind === "shortcut" && !change.remove) {
		return (
			<SampleSection>
				<SampleNumber unit={unit} title={title} />
			</SampleSection>
		);
	}
	if (change.kind === "fields") {
		return (
			<SampleSection>
				<PresetFields sample presets={[]} fields={change.fields} onChange={ignoreSample} />
			</SampleSection>
		);
	}
	if (change.kind === "form" && !change.remove && change.fields.length > 0) {
		return (
			<SampleSection>
				<PresetFields
					sample
					fields={change.fields}
					onChange={ignoreSample}
					presets={[change.preset]}
					initialPresetId={change.preset.id}
				/>
			</SampleSection>
		);
	}
	return null;
}
