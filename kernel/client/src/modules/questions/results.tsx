import type { Question, QuestionResult } from "@ryot-io/contract/modules/applications/questions";
import type { Formatters } from "@ryot-io/i18n/formatters";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	Button,
	Disclosure,
	DisclosurePanel,
	DisclosureTrigger,
	EmptyState,
	LoadMoreButton,
	Notice,
	Skeleton,
	StatusMessage,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef } from "react";

import { activateLink } from "#/modules/navigation/link-activation";
import { HISTORY_HREF } from "#/modules/shell/destinations";
import { JournalMap } from "#/modules/trackers/journal-map";

import { measureText } from "./publication";
import { PublishResults } from "./publish";
import { resultRowKey, useQuestionPages } from "./service";

type Evidence = ResultRow["evidence"][number];
type ResultRow = QuestionResult["rows"][number];

const evidenceHref = (key: string) => `${HISTORY_HREF}?key=${encodeURIComponent(key)}`;

const formatEvidenceDate = (formatters: Formatters, date: string, zone: string) =>
	formatters
		.dateTime({ dateStyle: "medium", timeZone: date.length === 10 ? "UTC" : zone })
		.format(Date.parse(date));

export function QuestionResults(props: {
	readonly reruns: number;
	readonly question: Question;
	readonly actions?: ReactNode;
}) {
	const t = useT();
	const navigate = useNavigate();
	const { rows, query } = useQuestionPages(props.question);
	const reruns = useRef(props.reruns);
	const { refetch } = query;
	useEffect(() => {
		if (reruns.current !== props.reruns) {
			reruns.current = props.reruns;
			refetch();
		}
	}, [props.reruns, refetch]);
	const first = query.pages.at(0);
	const complete = query.pages.every((page) => page.complete);
	const zone = first?.zone ?? "UTC";
	const most = Math.max(0, ...rows.map((row) => row.count));
	const points =
		props.question.location === undefined
			? []
			: rows.flatMap((row) =>
					row.evidence.flatMap((evidence) =>
						evidence.location === undefined
							? []
							: [
									{
										id: evidence.key,
										name: evidence.title,
										latitude: evidence.location.latitude,
										longitude: evidence.location.longitude,
									},
								],
					),
				);
	const uniquePoints = [...new Map(points.map((point) => [point.id, point])).values()];
	return (
		<section className="grid gap-4" aria-label={t(kernelMessage("client.questions.results"))}>
			{query.isError ? (
				<StatusMessage
					tone="error"
					action={{ onClick: query.retry, label: t(kernelMessage("common.action.try-again")) }}
				>
					{t(kernelMessage("client.questions.run-failed"))}
				</StatusMessage>
			) : null}
			{query.isPending ? <ResultsSkeleton /> : null}
			{first === undefined ? null : (
				<div className="flex flex-wrap items-center justify-between gap-3">
					{rows.length === 0 ? null : (
						<p className="text-heading font-semibold text-text tabular-nums">
							{t(kernelMessage("client.questions.total", { count: first.total }))}
						</p>
					)}
					<div className="ms-auto flex flex-wrap gap-2">
						<Button size="sm" variant="ghost" onClick={query.refetch} loading={query.isRefreshing}>
							<AppIcon name="rotate-ccw" />
							{t(kernelMessage("client.questions.run-again"))}
						</Button>
						{rows.length === 0 ? null : (
							<PublishResults
								rows={rows}
								unit={props.question.measure?.unit}
								key={stableStringify([props.question, rows])}
							/>
						)}
						{props.actions}
					</div>
				</div>
			)}
			{query.isSuccess && !complete ? (
				<Notice tone="warning" icon={<AppIcon name="circle-alert" />}>
					{t(kernelMessage("client.questions.incomplete"))}
				</Notice>
			) : null}
			{query.isSuccess && complete && rows.length === 0 ? (
				<EmptyState
					icon={<AppIcon size="lg" name="search-x" />}
					title={t(kernelMessage("client.questions.no-matches"))}
				/>
			) : null}
			{uniquePoints.length === 0 ? null : (
				<JournalMap
					points={uniquePoints}
					onSelect={(key) => void navigate({ search: { key }, to: HISTORY_HREF })}
				/>
			)}
			{rows.length === 0 ? null : (
				<ol className="divide-y divide-border overflow-hidden rounded-lg border border-border-card bg-surface">
					{rows.map((row) => (
						<ResultLine
							row={row}
							most={most}
							zone={zone}
							key={resultRowKey(row)}
							unit={props.question.measure?.unit}
						/>
					))}
				</ol>
			)}
			{query.hasNextPage ? (
				<LoadMoreButton
					onClick={query.loadMore}
					className="justify-self-start"
					isFetchingNextPage={query.isFetchingNextPage}
				/>
			) : null}
		</section>
	);
}

function ResultsSkeleton() {
	const t = useT();
	return (
		<div
			role="status"
			className="grid gap-2"
			aria-label={t(kernelMessage("common.status.loading"))}
		>
			<Skeleton className="h-11 rounded-md" />
			<Skeleton className="h-11 rounded-md" />
			<Skeleton className="h-11 rounded-md" />
		</div>
	);
}

function Measure(props: { readonly unit: string; readonly row: ResultRow }) {
	const t = useT();
	const formatters = useFormatters();
	if (props.row.value === null) {
		return null;
	}
	return (
		<span className="text-body font-semibold text-text tabular-nums">
			{measureText(t, formatters, props.unit, props.row.value)}
		</span>
	);
}

function EvidenceLink(props: { readonly zone: string; readonly evidence: Evidence }) {
	const t = useT();
	const navigate = useNavigate();
	const formatters = useFormatters();
	const { evidence } = props;
	const href = evidenceHref(evidence.key);
	const details = [
		...(evidence.date === null ? [] : [formatEvidenceDate(formatters, evidence.date, props.zone)]),
		...(evidence.favorites.length === 0
			? []
			: [
					t(
						kernelMessage("client.questions.favorites", {
							names: formatters.list({ type: "conjunction" }).format(evidence.favorites),
						}),
					),
				]),
	];
	return (
		<li>
			<a
				href={href}
				onClick={activateLink(() => navigate({ to: HISTORY_HREF, search: { key: evidence.key } }))}
				className="grid min-h-10 content-center gap-0.5 rounded-sm px-2 py-1.5 hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus pointer-coarse:min-h-11"
			>
				<span className="text-body text-text">{evidence.title}</span>
				{details.length === 0 ? null : (
					<span className="text-label text-text-muted">
						{formatters.list({ type: "unit" }).format(details)}
					</span>
				)}
			</a>
		</li>
	);
}

function ResultLine(props: {
	readonly most: number;
	readonly zone: string;
	readonly row: ResultRow;
	readonly unit: string | undefined;
}) {
	const t = useT();
	const { row } = props;
	const share = props.most === 0 ? 0 : (row.count / props.most) * 100;
	const summary = (
		<span className="grid min-w-0 flex-1 gap-1.5">
			<span className="flex items-baseline justify-between gap-3">
				<span className="min-w-0 truncate text-body text-text">{row.label}</span>
				<span className="flex shrink-0 items-baseline gap-3">
					{props.unit === undefined ? null : <Measure row={row} unit={props.unit} />}
					<span className="text-label text-text-muted tabular-nums">
						{t(kernelMessage("client.questions.count", { count: row.count }))}
					</span>
				</span>
			</span>
			<span aria-hidden="true" className="block h-1 overflow-hidden rounded-full bg-surface-2">
				<span style={{ width: `${share}%` }} className="block h-full rounded-full bg-accent" />
			</span>
		</span>
	);
	return (
		<li className="px-4 py-2.5">
			{row.evidence.length === 0 ? (
				summary
			) : (
				<Disclosure>
					<DisclosureTrigger
						variant="row"
						className="gap-3 rounded-sm focus-visible:outline-2 focus-visible:outline-focus"
						label={t(
							kernelMessage("client.questions.evidence", {
								label: row.label,
								count: row.evidence.length,
							}),
						)}
					>
						{summary}
					</DisclosureTrigger>
					<DisclosurePanel className="pt-2">
						<ul className="grid divide-y divide-border">
							{row.evidence.map((evidence) => (
								<EvidenceLink zone={props.zone} key={evidence.key} evidence={evidence} />
							))}
						</ul>
					</DisclosurePanel>
				</Disclosure>
			)}
		</li>
	);
}
