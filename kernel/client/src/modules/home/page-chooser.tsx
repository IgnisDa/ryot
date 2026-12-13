import type { ApplicationDestination } from "@ryot-io/contract/modules/applications/schemas";
import { formatDisplayText } from "@ryot-io/i18n/format";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	Button,
	Checkbox,
	Disclosure,
	DisclosurePanel,
	DisclosureTrigger,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";

import { groupByTracker } from "#/modules/shell/navigation-editor/draft";

import type { PageSelection } from "./pages";

export function PageChooser(props: {
	readonly selection: PageSelection;
	readonly onClose: (saved: boolean) => void;
	readonly catalog: readonly ApplicationDestination[];
}) {
	const t = useT();
	const hintId = useId();
	const group = useRef<HTMLFieldSetElement>(null);
	const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
	const chosen = props.catalog.flatMap(({ key }) => (picked.has(key) ? [key] : []));
	const { others, trackers } = groupByTracker(props.catalog);
	useEffect(() => group.current?.focus(), []);
	const toggle = (key: string, checked: boolean) =>
		setPicked((current) => {
			const next = new Set(current);
			if (checked) {
				next.add(key);
			} else {
				next.delete(key);
			}
			return next;
		});
	const choice = (destination: ApplicationDestination) => (
		<Checkbox
			disabled={props.selection.pending}
			checked={picked.has(destination.key)}
			onChange={(checked) => toggle(destination.key, checked)}
			label={
				<>
					<AppIcon name={destination.icon} className="-order-1 shrink-0 text-text-muted" />
					<span className="min-w-0 basis-full font-medium wrap-break-word">
						{formatDisplayText(t, destination.name)}
					</span>
				</>
			}
			className="h-full min-h-14 w-full min-w-0 cursor-pointer flex-wrap content-start justify-between rounded-lg border border-border-card bg-surface px-3.5 py-3 transition-colors duration-100 hover:bg-hover has-data-checked:border-accent-border has-data-checked:bg-accent-soft motion-reduce:transition-none"
		/>
	);
	return (
		<form
			className="grid gap-4"
			onSubmit={(event) => {
				event.preventDefault();
				props.selection.select(chosen, () => props.onClose(true));
			}}
		>
			<fieldset
				ref={group}
				tabIndex={-1}
				aria-describedby={hintId}
				className="grid min-w-0 gap-3 outline-none"
			>
				<legend className="sr-only">{t(kernelMessage("client.home.pages.choose"))}</legend>
				<p id={hintId} className="text-label text-text-muted">
					{t(kernelMessage("client.home.pages.choose.hint"))}
				</p>
				<ChoiceList choice={choice} destinations={trackers.length === 0 ? others : trackers} />
				{trackers.length === 0 || others.length === 0 ? null : (
					<Disclosure className="grid gap-3">
						<DisclosureTrigger
							variant="inline"
							className="self-start text-label font-semibold text-text-muted transition-colors duration-100 hover:text-text motion-reduce:transition-none"
						>
							{t(kernelMessage("client.home.pages.choose.more"))}
						</DisclosureTrigger>
						<DisclosurePanel>
							<ChoiceList choice={choice} destinations={others} />
						</DisclosurePanel>
					</Disclosure>
				)}
			</fieldset>
			<div className="flex flex-wrap gap-2">
				<Button type="submit" loading={props.selection.pending} disabled={props.selection.disabled}>
					{t(kernelMessage("client.home.pages.choose.submit", { count: chosen.length }))}
				</Button>
				<Button
					type="button"
					variant="ghost"
					disabled={props.selection.pending}
					onClick={() => props.onClose(false)}
				>
					{t(kernelMessage("client.home.pages.choose.keep"))}
				</Button>
			</div>
		</form>
	);
}

function ChoiceList(props: {
	readonly destinations: readonly ApplicationDestination[];
	readonly choice: (destination: ApplicationDestination) => ReactNode;
}) {
	return (
		<ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
			{props.destinations.map((destination) => (
				<li className="min-w-0" key={destination.key}>
					{props.choice(destination)}
				</li>
			))}
		</ul>
	);
}
