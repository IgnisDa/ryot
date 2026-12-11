import type { BackupRunIdResponse } from "@ryot-io/contract/modules/backups/schemas";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	createRyotHostMutation,
	createRyotQuery,
	paginationItems,
	useRyotInfiniteQuery,
	useRyotMutation,
} from "@ryot-io/plugin-client-sdk/react";
import { DestructiveConfirmation, LoadMoreButton, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import {
	type BackupRunItem,
	type BackupRunsPage,
	backupRunsRecipe,
} from "@ryot-io/ryotql-recipes/backups";
import { nextPageCursor } from "@ryot-io/ryotql/paging";
import { createFileRoute } from "@tanstack/react-router";
import { Effect } from "effect";
import { type ReactNode, useEffect, useRef, useState } from "react";

import type { AuthenticatedApiError } from "#/api/authenticated";
import { BackupsApi } from "#/api/backups";
import { KernelHostServices } from "#/host-services";
import { useTrackEvent } from "#/modules/analytics/provider";
import { AuthService } from "#/modules/auth/service";
import {
	BACKUP_LOAD_ERROR,
	type BackupRunListState,
	BackupsView,
} from "#/modules/backups/backups-view";
import {
	backupRunDeleteConfirmation,
	canDeleteBackupRun,
	liveBackupRun,
} from "#/modules/backups/presentation";
import { BackupRestoreWizard } from "#/modules/backups/restore-wizard";
import { demoProtectionMessage, useIsDemoSession } from "#/modules/demo-protection";
import { SettingsFrame } from "#/modules/settings/settings-frame";
import { LoadErrorState } from "#/modules/ui/load-error-state";
import { RUN_LIST_POLL_MS, useRunPolling } from "#/modules/ui/run/use-run-polling";
import { useSearchParamModal } from "#/modules/ui/search-param-modal";
import { StatusState } from "#/modules/ui/status-state";
import { RELATIVE_TIME_REFRESH_MS, useNowMs } from "#/modules/ui/use-now-ms";

const CREATE_FAILURE_DETAIL = kernelMessage("client.route.settings.backups.create-failed");

const DELETE_FAILURE_DETAIL = kernelMessage("client.route.settings.record-delete-failed");

const DOWNLOAD_FAILURE_DETAIL = kernelMessage("client.route.settings.backups.download-failed");

const PAGE_SIZE = 50;

const backupRunsQuery = createRyotQuery<string | undefined, BackupRunsPage>(
	({ client, input: after }) =>
		client.data.query(backupRunsRecipe, {}, { pages: { runs: { after, limit: PAGE_SIZE } } }),
);

const createBackupMutation = createRyotHostMutation<
	void,
	BackupRunIdResponse,
	KernelHostServices,
	AuthenticatedApiError
>(
	({ client, hostServices }) =>
		hostServices.runtime
			.runSync(BackupsApi)
			.createExport(hostServices.scope)
			.pipe(Effect.tap(() => client.mutationCompleted.refresh)),
	{ hostServices: KernelHostServices },
);

const deleteBackupMutation = createRyotHostMutation<
	BackupRunItem,
	BackupRunIdResponse,
	KernelHostServices,
	AuthenticatedApiError
>(
	({ input, client, hostServices }) =>
		hostServices.runtime
			.runSync(BackupsApi)
			.deleteRun(hostServices.scope, { params: { id: input.id } })
			.pipe(Effect.tap(() => client.mutationCompleted.refresh)),
	{ hostServices: KernelHostServices },
);

export const Route = createFileRoute("/_authenticated/settings/backups")({
	component: BackupsRoute,
	validateSearch: (search) => ({
		restore: search.restore === true || search.restore === "true" ? true : undefined,
	}),
});

function BackupsRoute() {
	const { server, runtime } = Route.useRouteContext();
	const isDemo = useIsDemoSession(runtime.runSync(AuthService).session(server));
	return isDemo ? <BackupsDemoProtected /> : <BackupsStandard />;
}

function BackupsFrame(props: { readonly children: ReactNode }) {
	const t = useT();
	return (
		<SettingsFrame
			backFallbackHref="/settings"
			title={t(kernelMessage("client.settings.section.backups"))}
		>
			{props.children}
		</SettingsFrame>
	);
}

function BackupsPending() {
	const t = useT();
	return (
		<BackupsFrame>
			<StatusMessage tone="pending" className="py-16 text-center text-body">
				{t(kernelMessage("client.route.settings.backups.loading"))}
			</StatusMessage>
		</BackupsFrame>
	);
}

function BackupsDemoProtected() {
	const t = useT();
	return (
		<BackupsFrame>
			<StatusState
				className="py-16"
				detail={t(demoProtectionMessage)}
				title={t(kernelMessage("client.route.settings.backups.unavailable"))}
			/>
		</BackupsFrame>
	);
}

function BackupsLoadError(props: { readonly onRetry: () => void }) {
	const t = useT();
	return (
		<BackupsFrame>
			<LoadErrorState
				onRetry={props.onRetry}
				title={t(BACKUP_LOAD_ERROR.title)}
				detail={t(BACKUP_LOAD_ERROR.detail)}
			/>
		</BackupsFrame>
	);
}

function BackupsStandard() {
	const t = useT();
	const navigate = Route.useNavigate();
	const { restore } = Route.useSearch();
	const pagination = useRyotInfiniteQuery(backupRunsQuery, undefined, {
		initialPageParam: undefined,
		getNextPageParam: nextPageCursor,
		getPageInput: (_, after: string | undefined) => after,
	});
	const trackEvent = useTrackEvent();
	const createMutation = useRyotMutation(createBackupMutation);
	const deleteMutation = useRyotMutation(deleteBackupMutation);
	const { scope, runtime } = Route.useRouteContext();
	const downloading = useRef<string | undefined>(undefined);
	const controller = useRef(new AbortController());
	const deleteTrigger = useRef<null | HTMLButtonElement>(null);
	const [downloadFailed, setDownloadFailed] = useState(false);
	const [downloadingRunId, setDownloadingRunId] = useState<string | undefined>();
	const [pendingDelete, setPendingDelete] = useState<undefined | BackupRunItem>();
	const firstPage = pagination.pages.at(0);
	const runs = paginationItems(
		pagination.pages,
		(page) => page.items,
		(run) => run.id,
	);
	let state: undefined | BackupRunListState;
	if (firstPage !== undefined) {
		state = runs.length === 0 ? { status: "empty" } : { runs, status: "ready" };
	}
	const live = liveBackupRun(runs);
	const nowMs = useNowMs(RELATIVE_TIME_REFRESH_MS);

	useEffect(() => () => controller.current.abort(), []);

	const wizard = useSearchParamModal({
		isOpen: restore === true,
		onCompleted: () => undefined,
		open: () => void navigate({ search: { restore: true } }),
		close: () => void navigate({ replace: true, search: { restore: undefined } }),
	});

	const startExport = () => {
		return Effect.runPromise(
			Effect.gen(function* () {
				if (live !== undefined) {
					return;
				}
				yield* createMutation.mutateEffect().pipe(
					Effect.tap(() => Effect.sync(() => trackEvent("Create Backup"))),
					Effect.ignoreCause,
				);
			}),
		);
	};

	const confirmDelete = (run: BackupRunItem) => {
		return Effect.runPromise(
			Effect.gen(function* () {
				if (!canDeleteBackupRun(run.status)) {
					setPendingDelete(undefined);
					return;
				}
				const deleted = yield* deleteMutation.mutateEffect(run).pipe(
					Effect.as(true),
					Effect.catchCause(() => Effect.succeed(false)),
				);
				if (!deleted) {
					return;
				}
				setPendingDelete(undefined);
			}),
		);
	};

	const startDownload = (run: BackupRunItem) => {
		if (downloading.current !== undefined) {
			return;
		}
		downloading.current = run.id;
		setDownloadFailed(false);
		setDownloadingRunId(run.id);
		runtime.runFork(
			Effect.flatMap(BackupsApi, (api) => api.downloadArchive(scope, run.id)).pipe(
				Effect.match({
					onSuccess: () => {
						downloading.current = undefined;
						setDownloadingRunId(undefined);
					},
					onFailure: () => {
						downloading.current = undefined;
						setDownloadingRunId(undefined);
						setDownloadFailed(true);
					},
				}),
			),
			{ signal: controller.current.signal },
		);
	};

	useRunPolling({
		refresh: pagination.refetch,
		enabled: live !== undefined,
		intervalMs: RUN_LIST_POLL_MS,
	});

	if (state === undefined) {
		return pagination.isError ? (
			<BackupsLoadError onRetry={pagination.refetch} />
		) : (
			<BackupsPending />
		);
	}

	return (
		<BackupsFrame>
			<BackupsView
				state={state}
				nowMs={nowMs}
				onDownload={startDownload}
				onOpenRestore={wizard.open}
				downloadingRunId={downloadingRunId}
				isCreating={createMutation.isPending}
				onCreateExport={() => void startExport()}
				downloadFailureDetail={downloadFailed ? t(DOWNLOAD_FAILURE_DETAIL) : undefined}
				createFailureDetail={createMutation.error === null ? undefined : t(CREATE_FAILURE_DETAIL)}
				onRequestDelete={(run, trigger) => {
					deleteMutation.reset();
					deleteTrigger.current = trigger;
					setPendingDelete(run);
				}}
			/>
			{pagination.hasNextPage && pagination.errorOperation !== "append" && (
				<div className="grid justify-items-center gap-2">
					<LoadMoreButton
						type="button"
						onClick={pagination.fetchNextPage}
						isFetchingNextPage={pagination.isFetchingNextPage}
						disabled={pagination.isFetching && !pagination.isFetchingNextPage}
						label={t(kernelMessage("client.route.settings.backups.load-more"))}
					/>
				</div>
			)}
			{pagination.errorOperation === "append" && (
				<div className="grid justify-items-center gap-2">
					<p role="alert" className="text-body text-danger">
						{t(kernelMessage("client.route.settings.backups.load-more-failed"))}
					</p>
					<LoadMoreButton
						type="button"
						onClick={pagination.retry}
						isFetchingNextPage={pagination.isFetchingNextPage}
						label={t(kernelMessage("client.route.settings.backups.load-more"))}
					/>
				</div>
			)}
			{pendingDelete === undefined ? null : (
				<DestructiveConfirmation
					triggerRef={deleteTrigger}
					pending={deleteMutation.isPending}
					onConfirm={() => void confirmDelete(pendingDelete)}
					detail={t(backupRunDeleteConfirmation(pendingDelete))}
					pendingLabel={t(kernelMessage("common.status.deleting"))}
					actionLabel={t(kernelMessage("client.route.settings.delete-record"))}
					title={t(kernelMessage("client.route.settings.backups.delete-title"))}
					errorMessage={deleteMutation.error === null ? undefined : t(DELETE_FAILURE_DETAIL)}
					onClose={() => {
						deleteMutation.reset();
						setPendingDelete(undefined);
					}}
				/>
			)}
			{restore === true && (
				<BackupRestoreWizard
					onClose={wizard.close}
					disabled={live !== undefined || createMutation.isPending}
				/>
			)}
		</BackupsFrame>
	);
}
