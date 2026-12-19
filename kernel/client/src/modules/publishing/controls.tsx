import {
	type PageSection,
	sectionKeepsUpdated,
	type SectionPreview,
	type ShareField,
} from "@ryot-io/contract/modules/publishing/schemas";
import { formatDisplayText } from "@ryot-io/i18n/format";
import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Checkbox, entitlementActionLabel, StatusMessage, SwitchRow } from "@ryot-io/plugin-ui-sdk";
import type { ReactNode } from "react";

import { useEntitlement } from "#/modules/entitlements/context";

import { sharingMessage } from "./service";

export function SharingFailure({ error }: { readonly error: unknown }) {
	const t = useT();
	return error ? <StatusMessage tone="error">{t(sharingMessage(error))}</StatusMessage> : null;
}

export function ControlGroup({
	label,
	children,
}: {
	readonly label: Text;
	readonly children: ReactNode;
}) {
	return (
		<fieldset className="grid min-w-0 gap-2.5">
			<legend className="mb-2.5 text-label font-semibold">{label}</legend>
			{children}
		</fieldset>
	);
}

/** What the section leaves out, so nothing goes missing without a word. */
export function LeftOut({ preview }: { readonly preview: SectionPreview }) {
	const t = useT();
	return (
		<>
			{preview.excluded > 0 ? (
				<p className="text-label text-text-muted">
					{t(kernelMessage("client.shared-pages.left-out", { count: preview.excluded }))}
				</p>
			) : null}
			{preview.truncated ? (
				<p className="text-label text-text-muted">
					{t(kernelMessage("client.shared-pages.truncated", { count: preview.total }))}
				</p>
			) : null}
		</>
	);
}

export function KeepUpdated({
	section,
	onChange,
}: {
	readonly section: PageSection;
	readonly onChange: (keepUpdated: boolean) => void;
}) {
	const t = useT();
	const pro = useEntitlement("pro");
	const checked = sectionKeepsUpdated(section);
	return (
		<SwitchRow
			checked={checked}
			onChange={onChange}
			disabled={!pro && !checked}
			title={entitlementActionLabel(
				t,
				t(kernelMessage("client.shared-pages.keep-updated")),
				"pro",
				pro,
			)}
			description={t(
				section.kind === "list"
					? kernelMessage("client.shared-pages.keep-updated-list")
					: kernelMessage("client.shared-pages.keep-updated-one"),
			)}
		/>
	);
}

/** The details visitors will see, split into facts about the items and facts about the owner. */
export function IncludedFields({
	one,
	fields,
	byline,
	include,
	onChange,
}: {
	/** The section shows a single item. */
	readonly one: boolean;
	readonly include: readonly string[];
	readonly fields: readonly ShareField[];
	readonly onChange: (include: readonly string[]) => void;
	readonly byline?: { readonly checked: boolean; readonly onChange: (checked: boolean) => void };
}) {
	const t = useT();
	const available = fields.filter(({ filled }) => filled);
	const checkbox = ({ id, label }: ShareField) => (
		<Checkbox
			key={id}
			checked={include.includes(id)}
			label={formatDisplayText(t, label)}
			onChange={(checked) =>
				onChange(checked ? [...include, id] : include.filter((field) => field !== id))
			}
		/>
	);
	const facts = available.filter(({ about }) => about === "item");
	const personal = available.filter(({ about }) => about === "owner");
	return (
		<>
			{facts.length > 0 ? (
				<ControlGroup
					label={t(
						one
							? kernelMessage("client.shared-pages.about-item")
							: kernelMessage("client.shared-pages.about-items"),
					)}
				>
					{facts.map(checkbox)}
				</ControlGroup>
			) : null}
			{personal.length > 0 || byline ? (
				<ControlGroup label={t(kernelMessage("client.shared-pages.about-you"))}>
					{byline ? (
						<Checkbox
							checked={byline.checked}
							onChange={byline.onChange}
							label={t(kernelMessage("client.shared-pages.your-name"))}
						/>
					) : null}
					{personal.map(checkbox)}
				</ControlGroup>
			) : null}
		</>
	);
}
