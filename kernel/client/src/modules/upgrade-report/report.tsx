import type {
	UpgradeReport,
	UpgradeRow,
	UpgradeStatus,
} from "@ryot-io/contract/modules/upgrade-report/contract";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { paginationItems, useRyotInfiniteQuery } from "@ryot-io/plugin-client-sdk/react";
import {
	Badge,
	Button,
	buttonClassName,
	EmptyState,
	MetricGrid,
	Notice,
	PagedReport,
	RowGroup,
	StatusMessage,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { Link } from "@tanstack/react-router";
import clsx from "clsx";
import { useId } from "react";

import { upgradeRecordCount, upgradeReportQuery, useUpgradeSummary } from "./service";

const STATUSES = ["attention", "pending", "transferred", "omitted"] as const;
const ISSUE_PREVIEW = 5;

const statusPresentation = {
	pending: {
		badge: "info",
		swatch: "bg-info",
		empty: kernelMessage("client.upgrade-report.empty.pending"),
		label: kernelMessage("client.upgrade-report.status.pending"),
	},
	omitted: {
		badge: "neutral",
		swatch: "bg-text-muted",
		empty: kernelMessage("client.upgrade-report.empty.omitted"),
		label: kernelMessage("client.upgrade-report.status.omitted"),
	},
	attention: {
		badge: "warning",
		swatch: "bg-warning",
		empty: kernelMessage("client.upgrade-report.empty.attention"),
		label: kernelMessage("client.upgrade-report.status.attention"),
	},
	transferred: {
		badge: null,
		swatch: "bg-success",
		empty: kernelMessage("client.upgrade-report.empty.transferred"),
		label: kernelMessage("client.upgrade-report.status.transferred"),
	},
} as const;

type Totals = UpgradeReport["totals"];

export function UpgradeReportScreen(props: {
	readonly details: boolean;
	readonly status: undefined | UpgradeStatus;
	readonly onShowDetails: (status: undefined | UpgradeStatus) => void;
	readonly onStatusChange: (status: undefined | UpgradeStatus) => void;
}) {
	const t = useT();
	const summary = useUpgradeSummary();
	const totals = summary.data?.totals;
	if (totals === undefined) {
		return summary.isError ? (
			<StatusMessage
				tone="error"
				action={{
					onClick: summary.refetch,
					disabled: summary.isFetching,
					label: t(kernelMessage("common.action.try-again")),
				}}
			>
				{t(kernelMessage("client.upgrade-report.load-failed"))}
			</StatusMessage>
		) : (
			<StatusMessage tone="pending">
				{t(kernelMessage("client.upgrade-report.loading"))}
			</StatusMessage>
		);
	}
	if (upgradeRecordCount(totals) === 0) {
		return <EmptyState title={t(kernelMessage("client.upgrade-report.empty.all"))} />;
	}
	return props.details ? (
		<UpgradeDetails totals={totals} status={props.status} onStatusChange={props.onStatusChange} />
	) : (
		<UpgradeOverview
			totals={totals}
			issues={summary.data?.rows ?? []}
			onShowDetails={props.onShowDetails}
		/>
	);
}

function RemedyLink(props: { readonly remedy: NonNullable<UpgradeRow["remedy"]> }) {
	const t = useT();
	const className = buttonClassName("secondary", "sm");
	return props.remedy === "imports" ? (
		<Link className={className} to="/settings/import-data" search={{ start: undefined }}>
			{t(kernelMessage("client.upgrade-report.remedy.imports"))}
		</Link>
	) : (
		<Link className={className} to="/settings/preferences">
			{t(kernelMessage("client.upgrade-report.remedy.preferences"))}
		</Link>
	);
}

function OutcomeNotice(props: { readonly totals: Totals }) {
	const t = useT();
	const { totals } = props;
	if (totals.pending > 0) {
		return (
			<Notice
				tone="info"
				icon={<AppIcon name="clock" />}
				title={t(kernelMessage("client.upgrade-report.outcome.pending", { count: totals.pending }))}
			>
				{t(kernelMessage("client.upgrade-report.outcome.pending-hint"))}
			</Notice>
		);
	}
	if (totals.attention > 0) {
		return (
			<Notice
				tone="warning"
				icon={<AppIcon name="circle-alert" />}
				title={t(
					kernelMessage("client.upgrade-report.outcome.attention", { count: totals.attention }),
				)}
			>
				{t(kernelMessage("client.upgrade-report.outcome.attention-hint"))}
			</Notice>
		);
	}
	return (
		<Notice
			tone="success"
			icon={<AppIcon name="circle-check" />}
			title={t(kernelMessage("client.upgrade-report.outcome.complete"))}
		/>
	);
}

function UpgradeRowItem(props: { readonly row: UpgradeRow; readonly showStatus: boolean }) {
	const t = useT();
	const { row } = props;
	const badge = statusPresentation[row.status].badge;
	const label = t(row.label);
	return (
		<div
			role="listitem"
			className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-4"
		>
			<div className="flex min-w-0 flex-1 flex-col gap-0.5">
				<div className="flex flex-wrap items-center gap-x-2 gap-y-1">
					<span className="text-body font-medium text-text">{label}</span>
					{props.showStatus && badge !== null ? (
						<Badge variant={badge}>{t(statusPresentation[row.status].label)}</Badge>
					) : null}
				</div>
				{row.reason === null ? null : <p className="text-label text-text-muted">{t(row.reason)}</p>}
			</div>
			{row.entityId === null && row.remedy === null ? null : (
				<div className="flex flex-wrap items-center gap-2">
					{row.remedy === null ? null : <RemedyLink remedy={row.remedy} />}
					{row.entityId === null ? null : (
						<Link
							to="/e/$entityId"
							params={{ entityId: row.entityId }}
							className={buttonClassName("secondary", "sm")}
							aria-label={t(kernelMessage("client.upgrade-report.open-item", { name: label }))}
						>
							{t(kernelMessage("client.upgrade-report.open"))}
							<AppIcon name="arrow-right" />
						</Link>
					)}
				</div>
			)}
		</div>
	);
}

function OutcomeFilters(props: {
	readonly totals: Totals;
	readonly status: undefined | UpgradeStatus;
	readonly onStatusChange: (status: undefined | UpgradeStatus) => void;
}) {
	const t = useT();
	const formatters = useFormatters();
	return (
		<div
			role="group"
			className="grid grid-cols-2 gap-2 sm:grid-cols-4"
			aria-label={t(kernelMessage("client.upgrade-report.filter"))}
		>
			{STATUSES.map((status) => {
				const pressed = props.status === status;
				return (
					<button
						key={status}
						type="button"
						aria-pressed={pressed}
						onClick={() => props.onStatusChange(pressed ? undefined : status)}
						className={clsx(
							"flex flex-col items-start gap-1 rounded-lg border px-3 py-2.5 text-left transition-colors duration-100 motion-reduce:transition-none",
							pressed
								? "border-brand bg-brand-soft"
								: "border-border-card bg-surface hover:border-border-strong",
						)}
					>
						<span className="flex items-center gap-1.5 text-label text-text-muted">
							<span
								aria-hidden="true"
								className={clsx("size-2 rounded-pill", statusPresentation[status].swatch)}
							/>
							{t(statusPresentation[status].label)}
						</span>
						<span className="font-display text-metric text-text tabular-nums">
							{formatters.number().format(props.totals[status])}
						</span>
					</button>
				);
			})}
		</div>
	);
}

function UpgradeOverview(props: {
	readonly totals: Totals;
	readonly issues: readonly UpgradeRow[];
	readonly onShowDetails: (status: undefined | UpgradeStatus) => void;
}) {
	const t = useT();
	const formatters = useFormatters();
	const issuesHeading = useId();
	const { totals } = props;
	const issues = props.issues.slice(0, ISSUE_PREVIEW);
	const stats = (["transferred", "attention", "pending", "omitted"] as const)
		.filter((status) => status === "transferred" || totals[status] > 0)
		.map((status) => ({
			key: status,
			label: t(statusPresentation[status].label),
			text: formatters.number().format(totals[status]),
			tone: status === "attention" ? ("warning" as const) : undefined,
		}));
	return (
		<div className="flex flex-col gap-6">
			<p className="text-body text-text-muted">{t(kernelMessage("client.upgrade-report.intro"))}</p>
			<OutcomeNotice totals={totals} />
			<MetricGrid compact variant="plain" metrics={stats} />
			{issues.length === 0 ? null : (
				<section className="flex flex-col gap-3" aria-labelledby={issuesHeading}>
					<h2 id={issuesHeading} className="text-body font-semibold text-text">
						{t(statusPresentation.attention.label)}
					</h2>
					<RowGroup role="list">
						{issues.map((row) => (
							<UpgradeRowItem row={row} key={row.key} showStatus={false} />
						))}
					</RowGroup>
					{totals.attention > issues.length ? (
						<Button
							size="sm"
							variant="secondary"
							className="self-start"
							onClick={() => props.onShowDetails("attention")}
						>
							{t(
								kernelMessage("client.upgrade-report.review-attention", {
									count: totals.attention,
								}),
							)}
						</Button>
					) : null}
				</section>
			)}
			<Button variant="ghost" className="self-start" onClick={() => props.onShowDetails(undefined)}>
				{t(kernelMessage("client.upgrade-report.view-details"))}
				<AppIcon name="arrow-right" />
			</Button>
		</div>
	);
}

function UpgradeDetails(props: {
	readonly totals: Totals;
	readonly status: undefined | UpgradeStatus;
	readonly onStatusChange: (status: undefined | UpgradeStatus) => void;
}) {
	const t = useT();
	const query = useRyotInfiniteQuery(
		upgradeReportQuery,
		{ status: props.status },
		{
			initialPageParam: 0,
			skipPageRefresh: true,
			getNextPageParam: (page: UpgradeReport) => page.nextOffset,
			getPageInput: (input, offset: number) => ({ ...input, offset }),
		},
	);
	const rows = paginationItems(
		query.pages,
		(page) => page.rows,
		(row) => row.key,
	);
	const shownTotal =
		props.status === undefined ? upgradeRecordCount(props.totals) : props.totals[props.status];
	const heading =
		props.status === undefined ? undefined : (
			<div className="flex items-center gap-2">
				<h2 className="text-body font-semibold text-text">
					{t(statusPresentation[props.status].label)}
				</h2>
				<Button size="sm" variant="ghost" onClick={() => props.onStatusChange(undefined)}>
					{t(kernelMessage("client.upgrade-report.show-all"))}
				</Button>
			</div>
		);
	return (
		<div className="flex flex-col gap-6">
			<OutcomeFilters
				totals={props.totals}
				status={props.status}
				onStatusChange={props.onStatusChange}
			/>
			<section
				className="flex flex-col gap-3"
				aria-label={t(kernelMessage("client.upgrade-report.records"))}
			>
				{query.pages.length === 0 && query.isError ? (
					<>
						{heading}
						<StatusMessage
							tone="error"
							action={{
								onClick: query.retry,
								disabled: query.isFetching,
								label: t(kernelMessage("common.action.try-again")),
							}}
						>
							{t(kernelMessage("client.upgrade-report.load-failed"))}
						</StatusMessage>
					</>
				) : (
					<PagedReport
						report={false}
						result={query}
						heading={heading}
						empty={rows.length === 0}
						caption={
							rows.length === 0
								? null
								: t(
										kernelMessage("client.upgrade-report.shown", {
											total: shownTotal,
											shown: rows.length,
										}),
									)
						}
						copy={{
							refresh: t(kernelMessage("common.action.refresh")),
							tryAgain: t(kernelMessage("common.action.try-again")),
							showMore: t(kernelMessage("common.action.load-more")),
							loading: t(kernelMessage("client.upgrade-report.loading")),
							refreshing: t(kernelMessage("client.upgrade-report.refreshing")),
							loadFailed: t(kernelMessage("client.upgrade-report.load-failed")),
							refreshFailed: t(kernelMessage("client.upgrade-report.refresh-failed")),
							appendFailed: t(kernelMessage("client.upgrade-report.load-more-failed")),
							empty: t(
								props.status === undefined
									? kernelMessage("client.upgrade-report.empty.all")
									: statusPresentation[props.status].empty,
							),
						}}
					>
						<RowGroup role="list">
							{rows.map((row) => (
								<UpgradeRowItem row={row} key={row.key} showStatus={props.status === undefined} />
							))}
						</RowGroup>
					</PagedReport>
				)}
			</section>
		</div>
	);
}
