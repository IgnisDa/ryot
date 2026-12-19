import type { ReviewContentReportBody } from "@ryot-io/contract/modules/content-reports/schemas";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { paginationItems, usePagination } from "@ryot-io/plugin-client-sdk/react";
import { Badge, Button, EmptyState, LoadMoreButton, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import type { ContentReportsPage } from "@ryot-io/ryotql-recipes/content-reports";
import { nextPageCursor } from "@ryot-io/ryotql/paging";
import { Effect } from "effect";
import { useState } from "react";

import { reportReasonMessages } from "#/modules/content-reports/reasons";
import { isUnauthorizedCause, withAdminAuthorization } from "#/modules/instance-admin/errors";

type ContentReport = ContentReportsPage["items"][number];

export function ContentReportsView(props: {
	readonly unauthorized: () => void;
	readonly load: (after: string | undefined) => Effect.Effect<ContentReportsPage, unknown>;
	readonly review: (
		reportId: string,
		body: ReviewContentReportBody,
	) => Effect.Effect<void, unknown>;
}) {
	const t = useT();
	const pagination = usePagination<ContentReportsPage, string | undefined>({
		initialPageParam: undefined,
		getNextPageParam: nextPageCursor,
		identity: "instance-admin-content-reports",
		load: (after) => withAdminAuthorization(props.load(after), props.unauthorized),
	});
	const reports = paginationItems(
		pagination.pages,
		(page) => page.items,
		(report) => report.id,
	);
	if (pagination.cause !== null && isUnauthorizedCause(pagination.cause)) {
		return null;
	}
	return (
		<section className="grid w-full gap-5" aria-labelledby="content-reports-title">
			<div className="grid gap-1">
				<h1 id="content-reports-title" className="font-display text-title">
					{t(kernelMessage("client.instance-admin.reports.title"))}
				</h1>
				<p className="text-body text-text-muted">
					{t(kernelMessage("client.instance-admin.reports.description"))}
				</p>
			</div>
			{reports.length > 0 && (
				<ul className="grid divide-y divide-border border-y border-border">
					{reports.map((report) => (
						<li key={report.id} className="grid gap-3 py-4">
							<ReportItem
								report={report}
								onReviewed={pagination.refetch}
								review={(body) =>
									withAdminAuthorization(props.review(report.id, body), props.unauthorized)
								}
							/>
						</li>
					))}
				</ul>
			)}
			{reports.length === 0 && pagination.pages.length > 0 && !pagination.isFetching && (
				<EmptyState
					icon={<AppIcon size="xl" name="flag" />}
					title={t(kernelMessage("client.instance-admin.reports.empty-title"))}
					description={t(kernelMessage("client.instance-admin.reports.empty-detail"))}
				/>
			)}
			{pagination.isPending || pagination.isFetchingNextPage ? (
				<StatusMessage tone="pending" className="py-12 text-center text-body">
					{t(kernelMessage("client.instance-admin.reports.loading"))}
				</StatusMessage>
			) : null}
			{pagination.errorOperation !== null && (
				<StatusMessage
					tone="error"
					className="text-body"
					action={{ onClick: pagination.retry, label: t(kernelMessage("common.action.try-again")) }}
				>
					{t(kernelMessage("client.instance-admin.reports.load-failed"))}
				</StatusMessage>
			)}
			{pagination.hasNextPage && pagination.errorOperation !== "append" && (
				<div className="flex justify-center">
					<LoadMoreButton
						type="button"
						onClick={pagination.fetchNextPage}
						isFetchingNextPage={pagination.isFetchingNextPage}
						disabled={pagination.isFetching && !pagination.isFetchingNextPage}
						label={t(kernelMessage("client.instance-admin.reports.load-more"))}
						loadingLabel={t(kernelMessage("client.instance-admin.reports.loading-more"))}
					/>
				</div>
			)}
		</section>
	);
}

function ReportItem(props: {
	readonly report: ContentReport;
	readonly onReviewed: () => void;
	readonly review: (body: ReviewContentReportBody) => Effect.Effect<void, unknown>;
}) {
	const t = useT();
	const { report } = props;
	const [pending, setPending] = useState(false);
	const [failed, setFailed] = useState(false);
	const reporter = report.reporter.items.at(0);
	const createdAt = new Date(report.createdAt);
	const decide = (decision: ReviewContentReportBody["decision"]) => {
		setPending(true);
		setFailed(false);
		void Effect.runPromise(
			props
				.review({ decision })
				.pipe(
					Effect.match({ onSuccess: props.onReviewed, onFailure: () => setFailed(true) }),
					Effect.ensuring(Effect.sync(() => setPending(false))),
				),
		);
	};
	return (
		<>
			<div className="flex flex-wrap items-start justify-between gap-2">
				<div className="grid min-w-0 gap-0.5">
					<h2 className="text-body font-semibold break-words text-text">
						{report.subjectName || t(kernelMessage("client.content-reports.restricted"))}
					</h2>
					<p className="text-label wrap-anywhere text-text-muted">
						{t(
							kernelMessage("client.instance-admin.reports.subject", {
								kind: report.subjectKind,
								detail: report.subjectDetail,
							}),
						)}
					</p>
				</div>
				{report.status === "open" ? null : (
					<Badge variant="neutral">
						{t(
							report.status === "resolved"
								? kernelMessage("client.instance-admin.reports.status.resolved")
								: kernelMessage("client.instance-admin.reports.status.dismissed"),
						)}
					</Badge>
				)}
			</div>
			<div className="grid gap-1">
				<p className="text-body font-medium text-text">{t(reportReasonMessages[report.reason])}</p>
				{report.details === null ? null : (
					<p className="text-body whitespace-pre-wrap wrap-anywhere text-text">{report.details}</p>
				)}
			</div>
			<p className="text-label wrap-anywhere text-text-muted">
				{t(
					reporter === undefined
						? kernelMessage("client.instance-admin.reports.reported-by-deleted", {
								date: createdAt,
							})
						: kernelMessage("client.instance-admin.reports.reported-by", {
								date: createdAt,
								name: reporter.name,
								email: reporter.email,
							}),
				)}
			</p>
			{failed ? (
				<StatusMessage tone="error">
					{t(kernelMessage("client.instance-admin.reports.review-failed"))}
				</StatusMessage>
			) : null}
			{report.status === "open" ? (
				<div className="flex flex-wrap gap-2">
					<Button
						size="sm"
						disabled={pending}
						onClick={() => decide("resolved")}
						variant={report.subjectKind === "entity" ? "danger" : "primary"}
					>
						{t(
							report.subjectKind === "entity"
								? kernelMessage("client.instance-admin.reports.hide")
								: kernelMessage("client.instance-admin.reports.resolve"),
						)}
					</Button>
					<Button
						size="sm"
						disabled={pending}
						variant="secondary"
						onClick={() => decide("dismissed")}
					>
						{t(kernelMessage("client.instance-admin.reports.dismiss"))}
					</Button>
				</div>
			) : null}
		</>
	);
}
