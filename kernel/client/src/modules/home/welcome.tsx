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

export function WelcomeIntro() {
	const t = useT();
	return (
		<div className="grid items-center gap-5 overflow-hidden rounded-xl bg-accent-soft p-5 sm:grid-cols-[1fr_auto] sm:p-6">
			<JournalStillLife />
			<div className="grid gap-1.5 sm:order-first">
				<h2 className="text-title font-semibold text-balance text-text">
					{t(kernelMessage("client.home.welcome.title"))}
				</h2>
				<p className="text-body text-pretty text-text-muted">
					{t(kernelMessage("client.home.welcome.description"))}
				</p>
			</div>
		</div>
	);
}

export function JournalLinks(props: {
	readonly firstRun: boolean;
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
			{props.firstRun && !props.readOnly ? (
				<MoreLink
					icon="plus"
					href="/trackers/new"
					title={kernelMessage("client.trackers.add.create")}
					description={kernelMessage("client.trackers.add.create.description")}
				/>
			) : null}
			{props.firstRun ? null : (
				<MoreLink
					icon="layers-3"
					href="/trackers"
					title={kernelMessage("client.trackers.title")}
					description={kernelMessage("client.trackers.manage.description")}
				/>
			)}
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

function JournalStillLife() {
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 220 150"
			className="h-32 w-auto justify-self-center sm:h-36 sm:justify-self-end"
		>
			<ellipse ry="7" rx="96" cx="112" cy="136" className="fill-accent-border opacity-20" />
			<g transform="rotate(-8 34 104)">
				<rect x="10" y="74" rx="4" width="44" height="58" className="fill-group-purple" />
				<rect x="14" y="78" rx="1.5" width="6" height="50" className="fill-surface opacity-30" />
				<rect x="26" y="88" rx="2" width="20" height="4" className="fill-surface opacity-80" />
			</g>
			<g transform="rotate(14 186 66)">
				<rect y="22" rx="4" x="170" width="32" height="88" className="fill-text-subtle" />
				<rect y="30" rx="2" x="178" width="16" height="20" className="fill-group-blue-soft" />
				<rect y="56" rx="2" x="178" width="16" height="20" className="fill-group-orange-soft" />
				<rect y="82" rx="2" x="178" width="16" height="20" className="fill-group-teal-soft" />
				{[28, 40, 52, 64, 76, 88, 100].map((y) => (
					<g key={y} className="fill-surface">
						<rect y={y} rx="1" x="172.5" width="3" height="5" />
						<rect y={y} rx="1" x="196.5" width="3" height="5" />
					</g>
				))}
			</g>
			<path
				className="fill-group-teal"
				d="M40 58 Q76 46 112 60 Q148 46 184 58 L184 128 Q148 116 112 132 Q76 116 40 128 Z"
			/>
			<path
				strokeWidth="1.5"
				className="fill-surface stroke-border-strong"
				d="M46 54 Q80 44 112 56 L112 126 Q80 114 46 122 Z"
			/>
			<path
				strokeWidth="1.5"
				className="fill-surface stroke-border-strong"
				d="M112 56 Q144 44 178 54 L178 122 Q144 114 112 126 Z"
			/>
			<g fill="none" strokeWidth="2" strokeLinecap="round" className="stroke-border-strong">
				<path d="M58 70 Q80 64 100 70" />
				<path d="M58 82 Q80 76 100 82" />
				<path d="M58 94 Q80 88 100 94" />
				<path d="M58 106 Q72 102 84 105" />
				<path d="M134 98 Q152 93 170 96" />
				<path d="M134 110 Q148 105 160 108" />
			</g>
			<rect y="60" rx="3" x="132" width="36" height="28" className="fill-accent-soft" />
			<circle r="4" cy="68" cx="158" className="fill-accent" />
			<path
				className="fill-group-teal-soft"
				d="M132 88 L145 73 L156 84 L161 79 L168 86 L168 88 Z"
			/>
			<path className="fill-accent" d="M118 46 H128 V142 L123 135 L118 142 Z" />
			<path
				className="fill-accent opacity-80"
				d="M30 30 L33 38 L41 41 L33 44 L30 52 L27 44 L19 41 L27 38 Z"
			/>
			<path
				className="fill-group-orange"
				d="M148 10 L150 15 L155 17 L150 19 L148 24 L146 19 L141 17 L146 15 Z"
			/>
		</svg>
	);
}
