import {
	createRyotMutation,
	type RyotQueryResult,
	type Text,
	useRyotMutation,
} from "@ryot-io/plugin-client-sdk/react";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { Button, EmptyState, ProgressBar, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { MarkdownContent, markdownPlainText } from "@ryot-io/plugin-ui-sdk/markdown";
import { SyncCountLine } from "@ryot-io/plugin-ui-sdk/sync";
import clsx from "clsx";
import { type ReactNode, useState } from "react";

import { useMediaMessages } from "../messages";
import type { MediaSummaryFact } from "./summary-state";
import type { MediaSyncCounts } from "./sync-counts";

export type MediaLabelledFact = { readonly value: ReactNode } & Omit<MediaSummaryFact, "value">;

export function MediaProgressBar(props: { readonly percent: number }) {
	const text = useMediaMessages();
	return (
		<ProgressBar
			max={100}
			tone="success"
			className="max-w-md"
			value={props.percent}
			label={text("primitives.progress")}
		/>
	);
}

export function MediaLoadError(props: { readonly message: Text; readonly onRetry: () => void }) {
	const text = useMediaMessages();
	return (
		<EmptyState
			tone="danger"
			description={props.message}
			action={
				<Button variant="secondary" onClick={props.onRetry}>
					{text("common.action.try-again")}
				</Button>
			}
		/>
	);
}

const openExternalLink = createRyotMutation<{ readonly url: string }, void>(({ input, client }) =>
	client.links.open(input).pipe(Effect.asVoid),
);

export function useMediaOpenLink() {
	const text = useMediaMessages();
	const { error, mutate } = useRyotMutation(openExternalLink);
	return {
		openLink: (url: string) => mutate({ url }),
		error: error === null ? null : text("primitives.link-failed"),
	};
}

export function MediaRefreshStatus(props: { readonly result: RyotQueryResult<unknown> }) {
	const text = useMediaMessages();
	if (props.result.status !== "error" || props.result.data === undefined) {
		return null;
	}
	return (
		<StatusMessage
			tone="pending"
			className="py-2 text-label"
			action={{ onClick: props.result.refetch, label: text("common.action.try-again") }}
		>
			{text("primitives.refresh-failed")}
		</StatusMessage>
	);
}

export function MediaLabeledRows(props: {
	readonly rows: readonly {
		readonly key: string;
		readonly title: Text;
		readonly detail?: Text | undefined;
	}[];
}) {
	return (
		<div className="flex flex-col gap-2.5">
			{props.rows.map((row) => (
				<div key={row.key} className="flex flex-col">
					<p className="font-medium text-label text-text">{row.title}</p>
					{row.detail === undefined || row.detail === "" ? null : (
						<p className="text-micro text-text-muted">{row.detail}</p>
					)}
				</div>
			))}
		</div>
	);
}

/** Provider prose, clamped to its first lines until someone asks for more. */
export function MediaDescription(props: { readonly text: string }) {
	const text = useMediaMessages();
	const [isExpanded, setIsExpanded] = useState(false);
	return (
		<div className="flex max-w-[62ch] flex-col gap-1">
			{isExpanded ? (
				<div className="text-body text-text-muted">
					<MediaMarkdown text={props.text} />
				</div>
			) : (
				<p className="line-clamp-3 text-body text-text-muted">{markdownPlainText(props.text)}</p>
			)}
			<div className="flex items-start">
				<Button variant="linkPlain" onClick={() => setIsExpanded(!isExpanded)}>
					{isExpanded ? text("summary.less") : text("summary.more")}
				</Button>
			</div>
		</div>
	);
}

export function MediaFactRow(props: {
	readonly compact: boolean;
	readonly facts: readonly MediaLabelledFact[];
}) {
	const { compact } = props;
	return (
		<div
			className={clsx(
				"flex flex-wrap items-center gap-y-4 pt-0.5",
				!compact && "flex-nowrap gap-x-4",
			)}
		>
			{props.facts.map((fact, index) => (
				<div
					key={fact.label}
					className={clsx("flex items-center gap-3", compact ? "w-1/2" : "w-auto flex-none")}
				>
					{index === 0 || (compact && index % 2 === 0) ? null : (
						<div className={clsx("flex", compact ? "mr-3" : "mr-4")}>
							<MediaFactDivider />
						</div>
					)}
					<MediaFact label={fact.label} value={fact.value} suffix={fact.suffix} />
				</div>
			))}
		</div>
	);
}

export function MediaExternalLink(props: {
	readonly href: string;
	readonly label: string;
	readonly className?: string;
	readonly children?: ReactNode;
}) {
	const { error, openLink } = useMediaOpenLink();
	return (
		<>
			<a
				href={props.href}
				aria-label={props.children === undefined ? undefined : props.label}
				onClick={(event) => {
					event.preventDefault();
					openLink(props.href);
				}}
				className={
					props.className ?? "touch-target relative font-medium text-label text-accent-text"
				}
				onAuxClick={(event) => {
					event.preventDefault();
					if (event.button === 1) {
						openLink(props.href);
					}
				}}
			>
				{props.children ?? props.label}
			</a>
			{error === null ? null : (
				<span role="alert" className="text-label text-text-muted">
					{error}
				</span>
			)}
		</>
	);
}

export function MediaOverviewSection(props: {
	readonly title: Text;
	readonly action?: ReactNode;
	readonly children: ReactNode;
	readonly className?: string | undefined;
	readonly titleHidden?: boolean | undefined;
	readonly sync?: undefined | MediaSyncCounts;
}) {
	const header =
		props.titleHidden !== true || props.sync !== undefined || props.action !== undefined;
	return (
		<section
			className={clsx("grid grid-cols-[minmax(0,1fr)] content-start gap-3", props.className)}
		>
			{header ? (
				<div className="flex flex-wrap items-center justify-between gap-3">
					<div className="flex min-w-0 items-baseline gap-3">
						{props.titleHidden === true ? null : (
							<h2 className="text-heading font-semibold text-text">{props.title}</h2>
						)}
						{props.sync === undefined ? null : (
							<span className="text-label text-text-muted">
								<SyncCountLine
									populating={props.sync.populating}
									translating={props.sync.translating}
								/>
							</span>
						)}
					</div>
					{props.action}
				</div>
			) : null}
			{props.children}
		</section>
	);
}

function MediaFactDivider() {
	return <div className="h-9 w-px bg-border" />;
}

function MediaMarkdown(props: { readonly text: string }) {
	const { error, openLink } = useMediaOpenLink();
	return (
		<>
			<MarkdownContent text={props.text} onOpenLink={openLink} />
			{error === null ? null : (
				<p role="alert" className="text-label text-text-muted">
					{error}
				</p>
			)}
		</>
	);
}

function MediaFact(props: {
	readonly label: string;
	readonly value: ReactNode;
	readonly suffix?: string | undefined;
}) {
	return (
		<div className="min-w-20">
			<p className="text-body font-semibold text-text tabular-nums">
				{props.value}
				{props.suffix === undefined ? null : (
					<span className="text-label font-normal text-text-muted">{props.suffix}</span>
				)}
			</p>
			<p className="text-label text-text-muted">{props.label}</p>
		</div>
	);
}
