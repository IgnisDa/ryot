import {
	type ListLayout,
	MAX_TITLE_LENGTH,
	PageAccent,
	type PageDraft,
	PageSection,
	type SectionPreview,
} from "@ryot-io/contract/modules/publishing/schemas";
import { formatDisplayText } from "@ryot-io/i18n/format";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { FilterRules } from "@ryot-io/plugin-client-sdk/filters";
import { useRyotMutation } from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	Checkbox,
	ChipRadioGroup,
	entitlementActionLabel,
	Field,
	FileButton,
	groupColorVariable,
	RadioGroup,
	ReorderableList,
	Select,
	TextArea,
	TextField,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { queryFilterFields } from "@ryot-io/ryotql-recipes/filters";
import clsx from "clsx";
import { Effect, Schema } from "effect";
import { useState } from "react";

import { impactHaptic, selectionHaptic } from "#/modules/device/haptics";
import { useEntitlement } from "#/modules/entitlements/context";

import { ControlGroup, IncludedFields, KeepUpdated, LeftOut, SharingFailure } from "./controls";
import { uploadPhotoMutation } from "./service";

export const PHOTO_TYPES = "image/jpeg,image/png,image/webp";
const MAX_TEXT_LENGTH = 4000;
const OUTLINE_ROW_HEIGHT = 48;
const LIST_LENGTHS = [5, 10, 25, 50, 100];
const ALL_ITEMS = "all";
const SAVED_ORDER = "saved";

type List = Extract<PageSection, { kind: "list" }>;
type Numbers = Extract<PageSection, { kind: "numbers" }>;
type Change = (section: PageSection, typing?: boolean) => void;

const chosen = (value: unknown) => (typeof value === "string" ? value : "");
const isSection = Schema.is(PageSection);

const layoutNames: Readonly<Record<ListLayout, ReturnType<typeof kernelMessage>>> = {
	list: kernelMessage("client.shared-pages.show.list"),
	shelf: kernelMessage("client.shared-pages.show.shelf"),
	table: kernelMessage("client.shared-pages.show.table"),
	gallery: kernelMessage("client.shared-pages.show.gallery"),
};
const layouts: readonly ListLayout[] = ["gallery", "shelf", "list", "table"];

const accentNames: Readonly<Record<PageAccent, ReturnType<typeof kernelMessage>>> = {
	blue: kernelMessage("client.shared-pages.accent.blue"),
	teal: kernelMessage("client.shared-pages.accent.teal"),
	orange: kernelMessage("client.shared-pages.accent.orange"),
	purple: kernelMessage("client.shared-pages.accent.purple"),
	crimson: kernelMessage("client.shared-pages.accent.crimson"),
	default: kernelMessage("client.shared-pages.accent.default"),
};

/** Uploads one picture at a time and hands over where it is kept. */
export function usePhotoUpload() {
	const upload = useRyotMutation(uploadPhotoMutation);
	return {
		error: upload.error,
		uploading: upload.isPending,
		upload: (file: File, then: (image: Extract<PageSection, { kind: "photo" }>["image"]) => void) =>
			void Effect.runPromise(
				upload
					.mutateEffect(file)
					.pipe(Effect.match({ onSuccess: then, onFailure: () => undefined })),
			),
	};
}

/** Everything that can be changed about one section. */
export function SectionSettings({
	section,
	preview,
	onChange,
}: {
	readonly onChange: Change;
	readonly section: PageSection;
	readonly preview: undefined | SectionPreview;
}) {
	const usable = preview && preview.state !== "missing" ? preview : undefined;
	return (
		<div className="grid min-w-0 gap-6">
			{section.kind === "photo" ? <PhotoSettings section={section} onChange={onChange} /> : null}
			{section.kind === "link" ? (
				<LinkSettings key={section.id} section={section} onChange={onChange} />
			) : null}
			<Words section={section} onChange={onChange} />
			{usable && section.kind === "list" ? (
				<ListSettings preview={usable} section={section} onChange={onChange} />
			) : null}
			{usable && section.kind === "numbers" ? (
				<NumbersSettings preview={usable} section={section} onChange={onChange} />
			) : null}
			{usable && "include" in section ? (
				<IncludedFields
					fields={usable.fields}
					include={section.include}
					one={section.kind !== "list"}
					onChange={(include) => onChange({ ...section, include })}
				/>
			) : null}
			{usable ? <LeftOut preview={usable} /> : null}
			{usable && "keepUpdated" in section ? (
				<div className="border-y border-border">
					<KeepUpdated
						section={section}
						onChange={(keepUpdated) => onChange({ ...section, keepUpdated })}
					/>
				</div>
			) : null}
		</div>
	);
}

/** The look of the whole page and the order of what is on it. */
export function PageSettings({
	draft,
	onMove,
	onEdit,
	onSelect,
	sectionName,
}: {
	readonly draft: PageDraft;
	readonly onEdit: (draft: PageDraft) => void;
	readonly onSelect: (section: string) => void;
	readonly onMove: (from: number, to: number) => void;
	readonly sectionName: (section: PageSection) => string;
}) {
	const t = useT();
	const pro = useEntitlement("pro");
	const accent = entitlementActionLabel(
		t,
		t(kernelMessage("client.shared-pages.accent")),
		"pro",
		pro,
	);
	return (
		<div className="grid min-w-0 gap-6">
			<ControlGroup label={accent}>
				<RadioGroup
					label={accent}
					value={draft.accent}
					className="flex flex-wrap gap-2"
					onChange={(next) => onEdit({ ...draft, accent: next })}
					options={PageAccent.literals.map((value) => ({ value, label: t(accentNames[value]) }))}
					renderOption={(option, selected) => ({
						className: clsx(
							"flex size-9 items-center justify-center rounded-pill pointer-coarse:size-11",
							selected && "ring-2 ring-text ring-inset",
						),
						content: (
							<span
								className="size-6 rounded-pill"
								style={{
									background:
										option.value === "default"
											? "var(--brand-text)"
											: groupColorVariable(option.value),
								}}
							/>
						),
					})}
				/>
			</ControlGroup>
			<Checkbox
				checked={draft.byline}
				onChange={(byline) => onEdit({ ...draft, byline })}
				label={t(kernelMessage("client.shared-pages.your-name"))}
			/>
			{draft.sections.length > 0 ? (
				<ControlGroup label={t(kernelMessage("client.shared-pages.sections"))}>
					<ReorderableList
						onReorder={onMove}
						items={draft.sections}
						itemLabel={sectionName}
						itemKey={({ id }) => id}
						itemHeight={OUTLINE_ROW_HEIGHT}
						onPickUp={() => Effect.runFork(impactHaptic)}
						onDrop={() => Effect.runFork(selectionHaptic)}
						label={t(kernelMessage("client.shared-pages.sections"))}
						renderItem={({ item, handle }) => (
							<div className="flex h-full min-w-0 items-center gap-1 bg-bg">
								{handle}
								<Button
									variant="ghost"
									onClick={() => onSelect(item.id)}
									className="min-w-0 flex-1 justify-start text-left"
								>
									<span className="truncate">{sectionName(item)}</span>
								</Button>
							</div>
						)}
					/>
				</ControlGroup>
			) : null}
		</div>
	);
}

function PhotoSettings({
	section,
	onChange,
}: {
	readonly onChange: Change;
	readonly section: Extract<PageSection, { kind: "photo" }>;
}) {
	const t = useT();
	const { error, upload, uploading } = usePhotoUpload();
	return (
		<>
			<FileButton
				variant="secondary"
				loading={uploading}
				accept={PHOTO_TYPES}
				className="justify-self-start"
				onPick={(file) => upload(file, (image) => onChange({ ...section, image }))}
			>
				<AppIcon name="image" />
				{t(kernelMessage("client.shared-pages.change-photo"))}
			</FileButton>
			<SharingFailure error={error} />
		</>
	);
}

function NumbersSettings({
	section,
	preview,
	onChange,
}: {
	readonly section: Numbers;
	readonly onChange: Change;
	readonly preview: SectionPreview;
}) {
	const t = useT();
	return preview.arguments
		.filter(({ choices }) => choices.length > 1)
		.map(({ key, label, choices }) => (
			<Field key={key} label={formatDisplayText(t, label)}>
				{(control) => (
					<Select
						{...control}
						label={formatDisplayText(t, label)}
						value={chosen(section.arguments[key])}
						onChange={(value) =>
							onChange({ ...section, arguments: { ...section.arguments, [key]: value } })
						}
						choices={choices.map((choice) => ({
							value: choice.value,
							label: formatDisplayText(t, choice.label),
						}))}
					/>
				)}
			</Field>
		));
}

function LinkSettings({
	section,
	onChange,
}: {
	readonly onChange: Change;
	readonly section: Extract<PageSection, { kind: "link" }>;
}) {
	const t = useT();
	const [url, setUrl] = useState(section.url);
	const valid = isSection({ ...section, url });
	return (
		<Field
			label={t(kernelMessage("client.shared-pages.link-url"))}
			error={valid ? undefined : t(kernelMessage("client.shared-pages.link-invalid"))}
		>
			{(control) => (
				<TextField
					{...control}
					type="url"
					value={url}
					inputMode="url"
					onChange={(event) => {
						const next = event.currentTarget.value.trim();
						setUrl(next);
						if (isSection({ ...section, url: next })) {
							onChange({ ...section, url: next }, true);
						}
					}}
				/>
			)}
		</Field>
	);
}

function Words({
	section,
	onChange,
}: {
	readonly onChange: Change;
	readonly section: PageSection;
}) {
	const t = useT();
	return (
		<>
			<Field optional label={t(kernelMessage("client.shared-pages.heading"))}>
				{(control) => (
					<TextField
						{...control}
						maxLength={MAX_TITLE_LENGTH}
						value={section.heading ?? ""}
						onChange={(event) => onChange({ ...section, heading: event.currentTarget.value }, true)}
					/>
				)}
			</Field>
			<Field
				optional={section.kind !== "text"}
				label={t(kernelMessage("client.shared-pages.text"))}
			>
				{(control) => (
					<TextArea
						{...control}
						value={section.body ?? ""}
						maxLength={MAX_TEXT_LENGTH}
						rows={section.kind === "text" ? 8 : 3}
						onChange={(event) => onChange({ ...section, body: event.currentTarget.value }, true)}
					/>
				)}
			</Field>
		</>
	);
}

function ListSettings({
	section,
	preview,
	onChange,
}: {
	readonly section: List;
	readonly onChange: Change;
	readonly preview: SectionPreview;
}) {
	const t = useT();
	const pro = useEntitlement("pro");
	const set = (next: Partial<List>) => onChange({ ...section, ...next });
	const lengths = LIST_LENGTHS.includes(section.limit ?? 5)
		? LIST_LENGTHS
		: [...LIST_LENGTHS, section.limit ?? 5].sort((left, right) => left - right);
	const fields = queryFilterFields(preview.filters);
	return (
		<>
			<ControlGroup label={t(kernelMessage("client.shared-pages.show"))}>
				<ChipRadioGroup
					overflow="wrap"
					value={section.show}
					onChange={(show) => set({ show })}
					label={t(kernelMessage("client.shared-pages.show"))}
					options={layouts.map((value) => ({ value, label: t(layoutNames[value]) }))}
				/>
			</ControlGroup>
			{preview.sorts.length > 0 ? (
				<Field label={t(kernelMessage("client.shared-pages.order"))}>
					{(control) => (
						<Select
							{...control}
							value={section.sort ?? SAVED_ORDER}
							label={t(kernelMessage("client.shared-pages.order"))}
							onChange={(value) => {
								const { sort: _sort, ...rest } = section;
								onChange(value === SAVED_ORDER ? rest : { ...rest, sort: value });
							}}
							choices={[
								{ value: SAVED_ORDER, label: t(kernelMessage("client.shared-pages.order.saved")) },
								...preview.sorts.flatMap(({ key, label, ascending, descending }) =>
									(
										[
											["asc", ascending],
											["desc", descending],
										] as const
									).map(([direction, name]) => ({
										value: `${key}-${direction}`,
										label: t(
											kernelMessage("client.shared-pages.order.choice", {
												field: label,
												direction: name,
											}),
										),
									})),
								),
							]}
						/>
					)}
				</Field>
			) : null}
			<Field label={t(kernelMessage("client.shared-pages.length"))}>
				{(control) => (
					<Select
						{...control}
						label={t(kernelMessage("client.shared-pages.length"))}
						value={section.limit === undefined ? ALL_ITEMS : String(section.limit)}
						onChange={(value) => {
							const { limit: _limit, ...rest } = section;
							onChange(value === ALL_ITEMS ? rest : { ...rest, limit: Number(value) });
						}}
						choices={[
							{ value: ALL_ITEMS, label: t(kernelMessage("client.shared-pages.length.all")) },
							...lengths.map((length) => ({
								value: String(length),
								label: t(kernelMessage("client.shared-pages.length.first", { count: length })),
							})),
						]}
					/>
				)}
			</Field>
			{fields.length > 0 ? (
				<ControlGroup
					label={entitlementActionLabel(
						t,
						t(kernelMessage("client.shared-pages.matching")),
						"pro",
						pro,
					)}
				>
					<FilterRules
						compact
						fields={fields}
						filter={section.filter}
						onChange={(filter) => {
							const { filter: _filter, ...rest } = section;
							onChange(filter ? { ...rest, filter } : rest);
						}}
					/>
				</ControlGroup>
			) : null}
		</>
	);
}
