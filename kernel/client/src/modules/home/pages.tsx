import type { ApplicationDestination } from "@ryot-io/contract/modules/applications/schemas";
import { formatDisplayText } from "@ryot-io/i18n/format";
import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button, EmptyState, Notice, RowGroup, Skeleton } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import clsx from "clsx";
import { useEffect, useId, useRef, useState } from "react";

import type { ArrangedDestination } from "#/modules/shell/destinations";
import { AddTrackerDialog } from "#/modules/trackers/add-tracker";

import { HomeLink } from "./home-link";
import { PageChooser } from "./page-chooser";

const ARRANGE_HREF = "/navigation?section=shown";

const tileClassName =
	"flex min-h-14 min-w-0 items-center gap-3 rounded-lg border px-3.5 py-3 transition-colors duration-100 motion-reduce:transition-none";

export type PageSelection = {
	readonly pending: boolean;
	readonly disabled: boolean;
	readonly untouched: boolean;
	readonly failure: null | Message;
	readonly dismissFailure: () => void;
	readonly select: (selection: null | readonly string[], onSaved?: () => void) => void;
};

export function HomePages(props: {
	readonly compact: boolean;
	readonly selection: null | PageSelection;
	readonly catalog: readonly ApplicationDestination[];
	readonly pages: undefined | readonly ArrangedDestination[];
}) {
	const t = useT();
	const headingId = useId();
	const heading = useRef<HTMLHeadingElement>(null);
	const trigger = useRef<HTMLButtonElement>(null);
	const refocus = useRef<null | "heading" | "trigger">(null);
	const [choosing, setChoosing] = useState(false);
	const [adding, setAdding] = useState(false);
	const { selection } = props;
	const canChoose =
		selection !== null &&
		selection.untouched &&
		props.pages !== undefined &&
		props.catalog.length > 0;
	const chooserOpen = choosing && canChoose;
	useEffect(() => {
		if (!chooserOpen && refocus.current !== null) {
			const target = refocus.current === "trigger" ? trigger.current : null;
			(target ?? heading.current)?.focus();
			refocus.current = null;
		}
	}, [chooserOpen]);
	let content = (
		<div role="status" className="grid grid-cols-2 gap-2 sm:grid-cols-3">
			<span className="sr-only">{t(kernelMessage("client.home.pages.loading"))}</span>
			<Skeleton className="h-14 rounded-lg" />
			<Skeleton className="h-14 rounded-lg" />
			<Skeleton className="h-14 rounded-lg" />
		</div>
	);
	if (chooserOpen) {
		content = (
			<PageChooser
				selection={selection}
				catalog={props.catalog}
				onClose={(saved) => {
					refocus.current = saved ? "heading" : "trigger";
					selection.dismissFailure();
					setChoosing(false);
				}}
			/>
		);
	} else if (props.pages?.length === 0) {
		content = (
			<RowGroup>
				<EmptyState
					icon={<AppIcon size="lg" name="layers-3" />}
					title={t(kernelMessage("client.home.pages.empty.title"))}
					description={t(kernelMessage("client.home.pages.empty.description"))}
					action={
						<div className="flex flex-wrap justify-center gap-2">
							<Button onClick={() => setAdding(true)}>
								<AppIcon name="plus" />
								{t(kernelMessage("client.home.add-tracker"))}
							</Button>
							{selection === null || selection.untouched ? null : (
								<Button
									variant="secondary"
									loading={selection.pending}
									disabled={selection.disabled}
									onClick={() => selection.select(null)}
								>
									{t(kernelMessage("client.home.pages.use-suggested"))}
								</Button>
							)}
						</div>
					}
				/>
			</RowGroup>
		);
	} else if (props.pages !== undefined) {
		content = (
			<ul aria-labelledby={headingId} className="grid grid-cols-2 gap-2 sm:grid-cols-3">
				{props.pages.map((page) => (
					<li key={page.key} className="min-w-0">
						{page.destination === null ? (
							<UnavailablePage />
						) : (
							<PageTile destination={page.destination} />
						)}
					</li>
				))}
				<li className="min-w-0">
					<button
						type="button"
						onClick={() => setAdding(true)}
						className={clsx(
							tileClassName,
							"w-full border-dashed border-border text-left text-text-muted hover:border-border-strong hover:text-text",
						)}
					>
						<AppIcon name="plus" className="shrink-0" />
						<span className="truncate text-body font-medium">
							{t(kernelMessage("client.home.add-tracker"))}
						</span>
					</button>
				</li>
			</ul>
		);
	}
	return (
		<section className="grid gap-3" aria-labelledby={headingId}>
			<div className="flex items-center justify-between gap-3">
				<div className="grid min-w-0 gap-0.5">
					<h2
						ref={heading}
						tabIndex={-1}
						id={headingId}
						className="text-label font-semibold text-text-muted outline-none"
					>
						{t(kernelMessage("client.home.pages"))}
					</h2>
					{canChoose && !chooserOpen ? (
						<p className="text-label text-text-subtle">
							{t(kernelMessage("client.home.pages.suggested"))}
						</p>
					) : null}
				</div>
				{canChoose && !chooserOpen ? (
					<Button
						size="sm"
						ref={trigger}
						variant="secondary"
						disabled={selection.disabled}
						onClick={() => setChoosing(true)}
					>
						{t(kernelMessage("client.home.pages.choose"))}
					</Button>
				) : null}
			</div>
			{selection?.failure == null ? null : <Notice tone="danger">{t(selection.failure)}</Notice>}
			{content}
			{adding ? (
				<AddTrackerDialog compact={props.compact} onClose={() => setAdding(false)} />
			) : null}
		</section>
	);
}

function UnavailablePage() {
	const t = useT();
	return (
		<HomeLink
			href={ARRANGE_HREF}
			className={clsx(
				tileClassName,
				"border-transparent bg-warning-soft hover:border-border-strong",
			)}
		>
			<AppIcon name="circle-alert" className="shrink-0 text-warning" />
			<span className="line-clamp-2 text-body font-medium text-text">
				{t(kernelMessage("client.home.page.unavailable"))}
			</span>
		</HomeLink>
	);
}

function PageTile(props: { readonly destination: ApplicationDestination }) {
	const t = useT();
	return (
		<HomeLink
			href={props.destination.href}
			className={clsx(tileClassName, "border-border-card bg-surface hover:bg-hover")}
		>
			<AppIcon name={props.destination.icon} className="shrink-0 text-text-muted" />
			<span className="truncate text-body font-medium text-text">
				{formatDisplayText(t, props.destination.name)}
			</span>
		</HomeLink>
	);
}
