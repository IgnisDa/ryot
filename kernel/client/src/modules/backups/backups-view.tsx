import { useFormatters, useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button, EmptyState, IconButton, ProgressBar, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import type { BackupRunItem } from "@ryot-io/ryotql-recipes/backups";

import {
	backupExpiryLabel,
	backupRunFailureNotice,
	backupRunKindLabel,
	backupRunOutcomeLabel,
	backupRunProgress,
	backupRunProgressText,
	canDeleteBackupRun,
	canDownloadBackupRun,
	liveBackupRun,
} from "#/modules/backups/presentation";
import { useIsDesktop } from "#/modules/shell/breakpoint";
import { formatRelativeTime } from "#/modules/ui/date-time";
import { runHistoryCaption, runStartedLabel } from "#/modules/ui/run/run-status";
import { LiveRunCard, RunHistory, RunList, RunSummary } from "#/modules/ui/run/run-views";

export const BACKUP_LOAD_ERROR = {
	title: kernelMessage("client.backups.load-error.title"),
	detail: kernelMessage("client.backups.load-error.detail"),
};

export type BackupRunListState =
	| { readonly status: "empty" }
	| { readonly status: "ready"; readonly runs: readonly BackupRunItem[] };

type BackupsViewProps = {
	readonly nowMs: number;
	readonly isCreating: boolean;
	readonly state: BackupRunListState;
	readonly onOpenRestore: () => void;
	readonly onCreateExport: () => void;
	readonly downloadingRunId: string | undefined;
	readonly createFailureDetail: string | undefined;
	readonly onDownload: (run: BackupRunItem) => void;
	readonly downloadFailureDetail: string | undefined;
	readonly onRequestDelete: (run: BackupRunItem, trigger: HTMLButtonElement) => void;
};

export function BackupsView(props: BackupsViewProps) {
	const buttonWidth = useIsDesktop() ? "auto" : "full";
	const t = useT();
	const runs = props.state.status === "ready" ? props.state.runs : [];
	const live = liveBackupRun(runs);
	const historyRuns = live === undefined ? runs : runs.filter((run) => run.id !== live.id);
	return (
		<div className="flex flex-col gap-6 pb-4">
			<p className="text-body leading-6 text-text-muted">
				{t(kernelMessage("client.backups.intro"))}
			</p>
			<div className="flex flex-col gap-2 sm:flex-row sm:items-center">
				{props.state.status === "empty" ? null : (
					<Button
						type="button"
						variant="primary"
						width={buttonWidth}
						disabled={live !== undefined}
						onClick={props.onCreateExport}
					>
						<AppIcon name="archive" className="text-accent-ink" />
						{t(
							props.isCreating
								? kernelMessage("common.status.starting")
								: kernelMessage("client.backups.create"),
						)}
					</Button>
				)}
				<Button
					type="button"
					width={buttonWidth}
					variant="secondary"
					onClick={props.onOpenRestore}
					disabled={live !== undefined || props.isCreating}
				>
					{t(kernelMessage("client.backups.wizard.title"))}
				</Button>
			</div>
			{live === undefined ? null : (
				<span className="text-label text-text-muted">
					{t(kernelMessage("client.backups.live-reason"))}
				</span>
			)}
			{props.createFailureDetail === undefined ? null : (
				<StatusMessage tone="error" className="text-body">
					{props.createFailureDetail}
				</StatusMessage>
			)}
			{props.downloadFailureDetail === undefined ? null : (
				<StatusMessage tone="error" className="text-body">
					{props.downloadFailureDetail}
				</StatusMessage>
			)}
			{live === undefined ? null : <LiveBackupRunCard run={live} nowMs={props.nowMs} />}
			{props.state.status !== "empty" ? null : (
				<EmptyState
					icon={<AppIcon size="lg" name="archive" />}
					title={t(kernelMessage("client.backups.empty.title"))}
					action={
						<Button
							type="button"
							variant="primary"
							width={buttonWidth}
							onClick={props.onCreateExport}
						>
							{t(
								props.isCreating
									? kernelMessage("common.status.starting")
									: kernelMessage("client.backups.create"),
							)}
						</Button>
					}
				/>
			)}
			{props.state.status === "empty" || historyRuns.length === 0 ? null : (
				<RunHistory label={t(kernelMessage("client.backups.recent"))}>
					<RunList>
						{historyRuns.map((run) => (
							<BackupHistoryRow
								run={run}
								key={run.id}
								nowMs={props.nowMs}
								onDownload={props.onDownload}
								onRequestDelete={props.onRequestDelete}
								isDownloading={props.downloadingRunId === run.id}
								downloadDisabled={props.downloadingRunId !== undefined}
							/>
						))}
					</RunList>
				</RunHistory>
			)}
		</div>
	);
}

function LiveBackupRunCard(props: { readonly nowMs: number; readonly run: BackupRunItem }) {
	const t = useT();
	const formatters = useFormatters();
	const progress = backupRunProgress(t, formatters, props.run);
	const label = t(backupRunKindLabel(props.run.kind));
	return (
		<LiveRunCard title={label} status={props.run.status}>
			<div className="flex flex-col gap-2">
				{progress.kind === "indeterminate" ? (
					<ProgressBar indeterminate tone="accent" label={label} valueText={progress.label} />
				) : (
					<ProgressBar
						max={100}
						tone="accent"
						label={label}
						value={progress.percent}
						valueText={backupRunProgressText(t, progress.percent)}
					/>
				)}
				<div className="flex items-center justify-between gap-3">
					<span className="text-label text-text-muted">
						{runStartedLabel(formatters, t, props.run, props.nowMs)}
					</span>
					<span className="text-label font-medium tabular-nums text-text-muted">
						{progress.label}
					</span>
				</div>
			</div>
		</LiveRunCard>
	);
}

function BackupHistoryRow(props: {
	readonly nowMs: number;
	readonly run: BackupRunItem;
	readonly isDownloading: boolean;
	readonly downloadDisabled: boolean;
	readonly onDownload: (run: BackupRunItem) => void;
	readonly onRequestDelete: (run: BackupRunItem, trigger: HTMLButtonElement) => void;
}) {
	const t = useT();
	const formatters = useFormatters();
	const kind = t(backupRunKindLabel(props.run.kind));
	const relative = formatRelativeTime(formatters, t, props.run.createdAt, props.nowMs);
	const notice =
		props.run.status === "failed" ? backupRunFailureNotice(props.run.failure) : undefined;
	const expiry = backupExpiryLabel(props.run, props.nowMs);
	const canDownload = canDownloadBackupRun(props.run, props.nowMs);
	const canDelete = canDeleteBackupRun(props.run.status);
	return (
		<div className="flex flex-col gap-2 py-3">
			<div className="flex items-center gap-3">
				<RunSummary
					title={kind}
					status={props.run.status}
					caption={runHistoryCaption(formatters, t, props.run, props.nowMs)}
					outcome={backupRunOutcomeLabel(t, formatters, props.run, props.nowMs)}
				/>
			</div>
			{notice === undefined ? null : (
				<p className="text-label leading-5 text-danger">{t(notice.detail)}</p>
			)}
			{!canDownload && !canDelete ? null : (
				<div className="flex items-center gap-3">
					{canDownload ? (
						<Button
							size="sm"
							type="button"
							variant="secondary"
							disabled={props.downloadDisabled}
							onClick={() => props.onDownload(props.run)}
							aria-label={t(kernelMessage("client.backups.download-aria", { relative }))}
						>
							<AppIcon name="download" className="text-text" />
							{t(
								props.isDownloading
									? kernelMessage("client.backups.download-preparing")
									: kernelMessage("common.action.download"),
							)}
						</Button>
					) : null}
					{canDownload && expiry !== undefined ? (
						<span className="min-w-0 flex-1 text-label text-text-muted">{t(expiry)}</span>
					) : null}
					{canDelete ? (
						<IconButton
							size="sm"
							tone="danger"
							className="ml-auto"
							onClick={(event) => props.onRequestDelete(props.run, event.currentTarget)}
							label={t(
								kernelMessage("client.backups.delete-aria", { relative, kind: props.run.kind }),
							)}
						>
							<AppIcon name="trash-2" />
						</IconButton>
					) : null}
				</div>
			)}
		</div>
	);
}
