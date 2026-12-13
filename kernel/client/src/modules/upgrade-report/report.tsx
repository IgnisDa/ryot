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
	PagedReport,
	RowGroup,
	StatusMessage,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { Link } from "@tanstack/react-router";
import clsx from "clsx";
import { useState } from "react";

import { upgradeReportQuery } from "./service";

const STATUSES = ["attention", "pending", "transferred", "omitted"] as const;

const statusPresentation = {
	pending: {
		badge: "info",
		swatch: "bg-info",
		empty: kernelMessage("client.upgrade-report.empty.pending"),
		label: kernelMessage("client.upgrade-report.status.pending"),
	},
	omitted: {
		badge: "neutral",
		swatch: "bg-text-subtle",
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

export function UpgradeReportScreen(props: {
	readonly status: undefined | UpgradeStatus;
	readonly onStatusChange: (status: undefined | UpgradeStatus) => void;
}) {
	const t = useT();
	const query = useRyotInfiniteQuery(
		upgradeReportQuery,
		{ status: props.status },
		{
			initialPageParam: 0,
			getNextPageParam: (page: UpgradeReport) => page.nextOffset,
			getPageInput: (input, offset: number) => ({ ...input, offset }),
		},
	);
	const rows = paginationItems(
		query.pages,
		(page) => page.rows,
		(row) => row.key,
	);
	const [loadedTotals, setLoadedTotals] = useState(query.data?.totals);
	if (query.data !== undefined && query.data.totals !== loadedTotals) {
		setLoadedTotals(query.data.totals);
	}
	const totals = query.data?.totals ?? loadedTotals;
	const recordCount =
		totals === undefined ? 0 : STATUSES.reduce((sum, status) => sum + totals[status], 0);
	let shownTotal = recordCount;
	if (totals !== undefined && props.status !== undefined) {
		shownTotal = totals[props.status];
	}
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
			<p className="text-body text-text-muted">{t(kernelMessage("client.upgrade-report.intro"))}</p>
			{totals === undefined || recordCount === 0 ? null : (
				<OutcomeSummary
					totals={totals}
					status={props.status}
					onStatusChange={props.onStatusChange}
				/>
			)}
			{totals !== undefined && recordCount === 0 ? (
				<EmptyState title={t(kernelMessage("client.upgrade-report.empty.all"))} />
			) : (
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
			)}
		</div>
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

function OutcomeSummary(props: {
	readonly totals: UpgradeReport["totals"];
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
								? "border-accent-border bg-accent-soft"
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
						<span className="text-metric font-semibold text-text tabular-nums">
							{formatters.number().format(props.totals[status])}
						</span>
					</button>
				);
			})}
		</div>
	);
}
