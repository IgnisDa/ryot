import type { Text } from "@ryot-app/i18n/text";
import type { ReactNode } from "react";

import { Button } from "./button";
import { EmptyState } from "./feedback";
import { LoadMoreButton } from "./load-more-button";
import { ReportText } from "./report";
import { StatusMessage } from "./status-message";

export type PagedReportCopy = {
	readonly empty: Text;
	readonly loading: Text;
	readonly refresh: Text;
	readonly showMore: Text;
	readonly tryAgain: Text;
	readonly loadFailed: Text;
	readonly refreshing: Text;
	readonly appendFailed: Text;
	readonly refreshFailed: Text;
};

export type PagedReportResult = {
	readonly isError: boolean;
	readonly retry: () => void;
	readonly refetch: () => void;
	readonly isFetching: boolean;
	readonly hasNextPage: boolean;
	readonly fetchNextPage: () => void;
	readonly pages: readonly unknown[];
	readonly isFetchingNextPage: boolean;
	readonly operation: null | PagedOperation;
	readonly errorOperation: null | PagedOperation;
};

type PagedOperation = "append" | "initial" | "refresh";

/** `report` places the caption and first-load notices in the surrounding report. */
export function PagedReport(props: {
	readonly empty: boolean;
	readonly report: boolean;
	readonly footer?: ReactNode;
	readonly heading?: ReactNode;
	readonly children: ReactNode;
	readonly caption: null | Text;
	readonly copy: PagedReportCopy;
	readonly result: PagedReportResult;
}) {
	const { copy, result } = props;
	let failure = copy.loadFailed;
	if (result.errorOperation === "append") {
		failure = copy.appendFailed;
	} else if (result.errorOperation === "refresh") {
		failure = copy.refreshFailed;
	}
	const caption =
		props.caption === null ? null : (
			<span className="text-label text-text-muted tabular-nums">{props.caption}</span>
		);
	const toolbar = (
		<>
			{caption !== null && props.report ? <ReportText>{caption}</ReportText> : caption}
			<Button size="sm" variant="secondary" onClick={result.refetch} disabled={result.isFetching}>
				{copy.refresh}
			</Button>
		</>
	);
	const error = (blocked: boolean) => (
		<StatusMessage
			tone="error"
			blocked={blocked}
			action={{ label: copy.tryAgain, onClick: result.retry, disabled: result.isFetching }}
		>
			{failure}
		</StatusMessage>
	);
	return (
		<>
			<div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-2">
				{props.heading === undefined ? (
					toolbar
				) : (
					<>
						{props.heading}
						<div className="flex items-center gap-3">{toolbar}</div>
					</>
				)}
			</div>
			{result.pages.length === 0 && result.isError ? error(props.report) : null}
			{result.pages.length === 0 && !result.isError ? (
				<StatusMessage tone="pending" blocked={props.report}>
					{copy.loading}
				</StatusMessage>
			) : null}
			{result.pages.length > 0 ? (
				<>
					{result.operation === "refresh" ? (
						<StatusMessage tone="pending">{copy.refreshing}</StatusMessage>
					) : null}
					{result.isError ? error(false) : null}
					{props.empty ? <EmptyState title={copy.empty} /> : props.children}
					{props.footer}
					{result.hasNextPage && !result.isError ? (
						<LoadMoreButton
							variant="secondary"
							label={copy.showMore}
							className="self-center"
							disabled={result.isFetching}
							onClick={result.fetchNextPage}
							isFetchingNextPage={result.isFetchingNextPage}
						/>
					) : null}
				</>
			) : null}
		</>
	);
}
