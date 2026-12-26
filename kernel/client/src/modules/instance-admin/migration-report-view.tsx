import type { Formatters } from "@ryot-io/i18n/formatters";
import type { Message } from "@ryot-io/i18n/message";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { paginationItems, usePagination } from "@ryot-io/plugin-client-sdk/react";
import { Button, EmptyState, LoadMoreButton, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { DataTable, type DataTableColumn } from "@ryot-io/plugin-ui-sdk/table";
import { nextPageCursor } from "@ryot-io/ryotql/paging";
import clsx from "clsx";
import { Effect } from "effect";
import { useState } from "react";

import { shareOrCopy } from "#/modules/device/share";
import { isUnauthorizedCause, withAdminAuthorization } from "#/modules/instance-admin/errors";
import {
	buildMigrationReportClipboardText,
	formatMigrationReportElapsed,
	migrationReportDetailProvenance,
	migrationReportLevelPresentation,
} from "#/modules/instance-admin/migration-report";
import type { InstanceAdminMigrationReport } from "#/modules/instance-admin/service";

type MigrationReportEntry = InstanceAdminMigrationReport["items"][number];

const formatMigrationReportTime = (formatters: Formatters, value: string) =>
	formatters
		.dateTime({
			day: "numeric",
			month: "short",
			year: "numeric",
			hour: "numeric",
			minute: "2-digit",
			second: "2-digit",
		})
		.format(new Date(value));

export function MigrationReportView(props: {
	readonly unauthorized: () => void;
	readonly load: (
		after: string | undefined,
	) => Effect.Effect<InstanceAdminMigrationReport, unknown>;
}) {
	const t = useT();
	const pagination = usePagination<InstanceAdminMigrationReport, string | undefined>({
		initialPageParam: undefined,
		getNextPageParam: nextPageCursor,
		identity: "instance-admin-migration-report",
		load: (after) => withAdminAuthorization(props.load(after), props.unauthorized),
	});
	const entries = paginationItems(
		pagination.pages,
		(page) => page.items,
		(entry) => String(entry.seq),
	);
	const unauthorized = pagination.cause !== null && isUnauthorizedCause(pagination.cause);

	if (unauthorized) {
		return null;
	}

	return (
		<section className="w-full" aria-labelledby="migration-report-title">
			<h1 id="migration-report-title" className="mb-5 font-display text-title">
				{t(kernelMessage("client.instance-admin.migration-report.title"))}
			</h1>
			{entries.length > 0 && (
				<DataTable
					data={entries}
					columns={migrationReportColumns(t)}
					getRowId={(entry) => String(entry.seq)}
					renderRow={(entry) => <MigrationReportRow entry={entry} />}
				/>
			)}
			{entries.length === 0 && pagination.pages.length > 0 && !pagination.isFetching && (
				<EmptyState
					icon={<AppIcon size="xl" name="clipboard-list" />}
					title={t(kernelMessage("client.instance-admin.migration-report.empty-title"))}
				/>
			)}
			{pagination.isPending ? (
				<StatusMessage tone="pending" className="py-12 text-center text-body">
					{t(kernelMessage("client.instance-admin.migration-report.loading"))}
				</StatusMessage>
			) : null}
			{pagination.errorOperation !== null && (
				<StatusMessage
					tone="error"
					className="text-body"
					action={{ onClick: pagination.retry, label: t(kernelMessage("common.action.try-again")) }}
				>
					{t(kernelMessage("client.instance-admin.migration-report.load-failed"))}
				</StatusMessage>
			)}
			{pagination.hasNextPage && pagination.errorOperation !== "append" && (
				<div className="mt-5 flex justify-center">
					<LoadMoreButton
						type="button"
						onClick={pagination.fetchNextPage}
						isFetchingNextPage={pagination.isFetchingNextPage}
						disabled={pagination.isFetching && !pagination.isFetchingNextPage}
						label={t(kernelMessage("client.instance-admin.migration-report.load-more"))}
						loadingLabel={t(kernelMessage("client.instance-admin.migration-report.loading-more"))}
					/>
				</div>
			)}
		</section>
	);
}

const migrationReportColumns = (
	t: (message: Message) => Text,
): ReadonlyArray<DataTableColumn<MigrationReportEntry>> => [
	{
		id: "time",
		headerClassName: "hidden w-44 lg:table-cell",
		header: t(kernelMessage("client.instance-admin.migration-report.column.time")),
	},
	{
		id: "severity",
		headerClassName: "hidden w-28 lg:table-cell",
		header: t(kernelMessage("client.instance-admin.migration-report.column.severity")),
	},
	{
		id: "phase",
		headerClassName: "hidden w-52 lg:table-cell",
		header: t(kernelMessage("client.instance-admin.migration-report.column.phase")),
	},
	{
		id: "message",
		headerClassName: "lg:min-w-72",
		header: t(kernelMessage("client.instance-admin.migration-report.column.message")),
	},
	{
		id: "count",
		align: "end",
		headerClassName: "hidden lg:table-cell",
		header: t(kernelMessage("client.instance-admin.migration-report.column.count")),
	},
	{
		align: "end",
		id: "elapsed",
		headerClassName: "hidden lg:table-cell",
		header: t(kernelMessage("client.instance-admin.migration-report.column.elapsed")),
	},
];

function DetailList(props: { readonly entry: MigrationReportEntry }) {
	const t = useT();
	const { entry } = props;
	const code = entry.code;
	if (code === null) {
		return null;
	}
	const details = entry.details.items.map(({ detail }) => detail);
	const remaining = (entry.totalDetails ?? details.length) - details.length;
	return (
		<div className="grid gap-3 p-4">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<span className="text-label text-text-muted">
					{details.length === 0
						? t(kernelMessage("client.instance-admin.migration-report.no-detail"))
						: remaining > 0 &&
							t(
								kernelMessage("client.instance-admin.migration-report.more-detail", {
									count: remaining,
								}),
							)}
				</span>
				<Button
					size="sm"
					type="button"
					variant="secondary"
					onClick={() =>
						Effect.runFork(
							shareOrCopy({
								text: buildMigrationReportClipboardText(t, {
									code,
									details,
									phase: entry.phase,
									message: entry.message,
									totalDetails: entry.totalDetails,
								}),
							}),
						)
					}
				>
					<AppIcon name="copy" />
					{t(kernelMessage("client.instance-admin.migration-report.copy-details"))}
				</Button>
			</div>
			{details.length > 0 && (
				<ul className="grid divide-y divide-border">
					{details.map((detail) => (
						<li key={detail.key} className="grid gap-2 py-2.5">
							<div className="grid gap-0.5">
								<span className="text-label font-medium text-text">{detail.label}</span>
								<span className="text-label leading-5 text-text-muted">{detail.sentence}</span>
							</div>
							<dl className="grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-x-4 gap-y-2">
								{migrationReportDetailProvenance(detail).map((provenance) => (
									<div key={provenance.key} className="grid min-w-0 gap-0.5">
										<dt className="text-micro text-text-muted">{provenance.key}</dt>
										<dd className="font-mono text-micro break-all text-text-muted">
											{provenance.value}
										</dd>
									</div>
								))}
							</dl>
						</li>
					))}
				</ul>
			)}
		</div>
	);
}

function MigrationReportRow(props: { readonly entry: MigrationReportEntry }) {
	const t = useT();
	const formatters = useFormatters();
	const { entry } = props;
	const [isExpanded, setIsExpanded] = useState(false);
	const level = migrationReportLevelPresentation(entry.level);
	const detailsId = `migration-report-details-${entry.seq}`;
	const severity = (
		<span className={clsx("flex items-center gap-1.5 font-semibold", level.tone)}>
			<AppIcon size="xs" name={level.icon} />
			{t(level.label)}
		</span>
	);
	const count = entry.count === null ? null : formatters.number().format(entry.count);
	return (
		<>
			<tr className="border-t border-border">
				<td className="hidden px-3 py-2.5 whitespace-nowrap text-text-muted lg:table-cell">
					{formatMigrationReportTime(formatters, entry.createdAt)}
				</td>
				<td className="hidden px-3 py-2.5 lg:table-cell">{severity}</td>
				<td className="hidden px-3 py-2.5 text-text lg:table-cell">{entry.phase}</td>
				<td className="px-3 py-2.5 text-text">
					{entry.code === null ? (
						entry.message
					) : (
						<button
							type="button"
							aria-controls={detailsId}
							aria-expanded={isExpanded}
							className="flex w-full items-start gap-2 text-left"
							onClick={() => setIsExpanded((expanded) => !expanded)}
						>
							<span className="min-w-0 flex-1">{entry.message}</span>
							<AppIcon
								size="sm"
								className="mt-0.5 shrink-0 text-text-muted"
								name={isExpanded ? "chevron-up" : "chevron-down"}
							/>
						</button>
					)}
					<div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 wrap-anywhere text-text-muted lg:hidden">
						{severity}
						<span>{entry.phase}</span>
						{count === null ? null : (
							<span>
								{t(
									kernelMessage("client.instance-admin.migration-report.count-summary", { count }),
								)}
							</span>
						)}
					</div>
				</td>
				<td className="hidden px-3 py-2.5 text-right whitespace-nowrap text-text-muted lg:table-cell">
					{count ?? "-"}
				</td>
				<td className="hidden px-3 py-2.5 text-right whitespace-nowrap text-text-muted lg:table-cell">
					{formatMigrationReportElapsed(formatters, entry.elapsedSeconds)}
				</td>
			</tr>
			{isExpanded ? (
				<tr id={detailsId}>
					<td colSpan={6} className="bg-surface-2">
						<DetailList entry={entry} />
					</td>
				</tr>
			) : null}
		</>
	);
}
