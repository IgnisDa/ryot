import type { ApplicationDestination } from "@ryot-io/contract/modules/applications/schemas";
import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Notice, RowGroup } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { useEffect, useId, useRef, useState } from "react";

import { HomeLink } from "./home-link";
import { PageChooser } from "./page-chooser";
import type { PageSelection } from "./pages";

const rowClassName =
	"flex min-h-14 w-full items-center gap-4 px-4 py-3 text-left transition-colors duration-100 hover:bg-hover motion-reduce:transition-none";

export function WelcomeIntro() {
	const t = useT();
	return (
		<div className="grid gap-1.5">
			<h2 className="text-title font-semibold text-balance text-text">
				{t(kernelMessage("client.home.welcome.title"))}
			</h2>
			<p className="text-body text-pretty text-text-muted">
				{t(kernelMessage("client.home.welcome.description"))}
			</p>
		</div>
	);
}

export function MoreLink(props: {
	readonly icon: string;
	readonly href: string;
	readonly title: Message;
	readonly description?: Message;
}) {
	return (
		<HomeLink href={props.href} className={rowClassName}>
			<AppIcon name={props.icon} className="shrink-0 text-text-muted" />
			<RowText title={props.title} description={props.description} />
			<AppIcon name="chevron-right" className="shrink-0 text-text-subtle" />
		</HomeLink>
	);
}

export function JournalLinks(props: {
	readonly readOnly: boolean;
	readonly selection: null | PageSelection;
	readonly catalog: readonly ApplicationDestination[];
}) {
	const t = useT();
	const headingId = useId();
	const trigger = useRef<HTMLButtonElement>(null);
	const links = useRef<HTMLDivElement>(null);
	const refocus = useRef(false);
	const [choosing, setChoosing] = useState(false);
	const { selection } = props;
	const canChoose =
		selection !== null && selection.untouched && !props.readOnly && props.catalog.length > 0;
	const chooserOpen = choosing && canChoose;
	useEffect(() => {
		if (!chooserOpen && refocus.current) {
			(trigger.current ?? links.current)?.focus();
			refocus.current = false;
		}
	}, [chooserOpen]);
	if (chooserOpen) {
		return (
			<section className="grid gap-3" aria-labelledby={headingId}>
				<h2 id={headingId} className="text-label font-semibold text-text-muted outline-none">
					{t(kernelMessage("client.home.welcome.choose"))}
				</h2>
				{selection.failure === null ? null : <Notice tone="danger">{t(selection.failure)}</Notice>}
				<PageChooser
					selection={selection}
					catalog={props.catalog}
					onClose={() => {
						refocus.current = true;
						selection.dismissFailure();
						setChoosing(false);
					}}
				/>
			</section>
		);
	}
	return (
		<RowGroup ref={links} tabIndex={-1}>
			{canChoose ? (
				<button
					type="button"
					ref={trigger}
					className={rowClassName}
					disabled={selection.disabled}
					onClick={() => setChoosing(true)}
				>
					<AppIcon name="clipboard-list" className="shrink-0 text-text-muted" />
					<RowText
						title={kernelMessage("client.home.welcome.choose")}
						description={kernelMessage("client.home.pages.choose.hint")}
					/>
					<AppIcon name="chevron-right" className="shrink-0 text-text-subtle" />
				</button>
			) : null}
			{!props.readOnly ? (
				<MoreLink
					icon="plus"
					href="/trackers/new"
					title={kernelMessage("client.trackers.add.create")}
					description={kernelMessage("client.trackers.add.create.description")}
				/>
			) : null}
			<MoreLink
				icon="download"
				href="/settings/import-data"
				title={kernelMessage("client.home.import")}
				description={kernelMessage("client.home.import.description")}
			/>
		</RowGroup>
	);
}

function RowText(props: { readonly title: Message; readonly description?: Message }) {
	const t = useT();
	return (
		<span className="grid min-w-0 flex-1">
			<span className="text-body font-medium text-text">{t(props.title)}</span>
			{props.description === undefined ? null : (
				<span className="text-label text-text-muted">{t(props.description)}</span>
			)}
		</span>
	);
}
