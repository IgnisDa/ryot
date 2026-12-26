import type { Text } from "@ryot-io/plugin-client-sdk/react";
import { useFormatters } from "@ryot-io/plugin-client-sdk/react";
import { Button, MotionList, Notice } from "@ryot-io/plugin-ui-sdk";
import { formatDate } from "@ryot-io/plugin-ui-sdk/datetime";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";

import type { WorkoutEditorDraft } from "../../shared/workout-editor-draft";
import { useAccountTimeZone } from "../account-time-zone";
import { useFitnessMessages } from "../messages";
import { clockTime } from "./clock";
import { isWorkoutEditorSaving, type WorkoutEditorControllerSnapshot } from "./controller-types";
import type { SavedEntityId } from "./use-editor-actions";

const alert = <AppIcon name="circle-alert" />;

const timerIcon = <AppIcon name="timer" />;

export function EditorNotices(props: {
	readonly live: boolean;
	readonly paused: boolean;
	readonly locked: boolean;
	readonly compact: boolean;
	readonly disabled: boolean;
	readonly template: boolean;
	readonly conflict: boolean;
	readonly onSave: () => void;
	readonly historical: boolean;
	readonly hasContext: boolean;
	readonly onFlush: () => void;
	readonly unconfirmed: boolean;
	readonly onReload: () => void;
	readonly onResume: () => void;
	readonly onDiscard: () => void;
	readonly onSaveAgain: () => void;
	readonly onRetryLoad: () => void;
	readonly retryableRequest: boolean;
	readonly measurementError: boolean;
	readonly message: Text | undefined;
	readonly onRetryRequest: () => void;
	readonly onRetrySettings: () => void;
	readonly onAllowExactAlerts: () => void;
	readonly onRetryMeasurements: () => void;
	readonly onDiscardUnconfirmed: () => void;
	readonly saved: undefined | SavedEntityId;
	readonly draft: undefined | WorkoutEditorDraft;
	readonly snapshot: WorkoutEditorControllerSnapshot;
	readonly exercises: { readonly isError: boolean; readonly refetch: () => void };
}) {
	const text = useFitnessMessages();
	const formatters = useFormatters();
	const timeZone = useAccountTimeZone();
	const { draft, saved, snapshot, exercises } = props;
	const ready = snapshot.status === "ready" && draft !== undefined && props.hasContext;
	return (
		<MotionList className="grid gap-3 empty:hidden">
			{props.conflict && draft !== undefined ? (
				<Notice
					icon={alert}
					tone="danger"
					title={text("client.notices.conflict-title")}
					action={
						props.disabled ? undefined : (
							<Button size="sm" variant="secondary" onClick={props.onReload}>
								{text("client.notices.reload")}
							</Button>
						)
					}
				>
					{text("client.notices.conflict-body")}
				</Notice>
			) : null}
			{props.message === undefined ? null : (
				<Notice
					icon={alert}
					tone="danger"
					action={
						snapshot.status === "empty" && props.retryableRequest ? (
							<Button size="sm" variant="secondary" onClick={props.onRetryRequest}>
								{text("common.action.try-again")}
							</Button>
						) : undefined
					}
				>
					{props.message}
				</Notice>
			)}
			{snapshot.contextError === undefined ? null : (
				<Notice
					tone="warning"
					icon={<AppIcon name="refresh-cw" />}
					title={text("client.notices.settings-title")}
					action={
						<Button size="sm" variant="secondary" onClick={props.onRetrySettings}>
							{text("common.action.try-again")}
						</Button>
					}
				/>
			)}
			{snapshot.status === "recovery-error" ? (
				<Notice
					icon={alert}
					tone="danger"
					title={text("client.notices.recovery-title")}
					action={
						<div className="flex flex-wrap gap-1.5">
							<Button size="sm" onClick={props.onRetryLoad}>
								{text("common.action.try-again")}
							</Button>
							<Button size="sm" variant="dangerGhost" onClick={props.onDiscard}>
								{text("client.notices.discard-unreadable")}
							</Button>
						</div>
					}
				>
					{text("client.notices.recovery-body")}
				</Notice>
			) : null}
			{snapshot.status === "empty" && saved !== undefined ? (
				<Notice tone="success" icon={<AppIcon name="circle-check" />}>
					{text("client.notices.saved", { target: props.template ? "template" : "workout" })}
				</Notice>
			) : null}
			{ready && props.template ? (
				<Notice
					tone="info"
					icon={<AppIcon name="layers-3" />}
					title={text("client.notices.template-title")}
				>
					{text("client.notices.template-body")}
				</Notice>
			) : null}
			{ready && props.historical ? (
				<Notice
					tone="info"
					icon={<AppIcon name="calendar" />}
					title={text("client.notices.historical-title")}
				>
					{draft.startedAt === undefined ? null : (
						<p>
							{draft.endedAt === undefined
								? text("client.notices.historical-when", {
										start: clockTime(formatters, draft.startedAt, timeZone) ?? "",
										date: formatDate(formatters, "date", draft.startedAt, timeZone),
									})
								: text("client.notices.historical-when-range", {
										end: clockTime(formatters, draft.endedAt, timeZone) ?? "",
										start: clockTime(formatters, draft.startedAt, timeZone) ?? "",
										date: formatDate(formatters, "date", draft.startedAt, timeZone),
									})}
						</p>
					)}
					<p>{text("client.notices.historical-body")}</p>
				</Notice>
			) : null}
			{ready && props.paused ? (
				<Notice
					tone="warning"
					icon={<AppIcon name="pause" />}
					title={text("client.notices.paused-title")}
					action={
						<Button size="sm" disabled={props.locked} onClick={props.onResume}>
							{text("client.home.draft-live-resume")}
						</Button>
					}
				>
					{text("client.notices.paused-body")}
				</Notice>
			) : null}
			{ready && snapshot.uploading ? (
				<Notice
					tone="info"
					icon={<AppIcon name="refresh-cw" />}
					title={text("client.notices.uploading-title")}
				>
					{text("client.notices.uploading-body")}
				</Notice>
			) : null}
			{ready && snapshot.uploadError !== undefined ? (
				<Notice icon={alert} tone="danger" title={text("client.notices.upload-failed-title")}>
					{text("client.notices.upload-failed-body")}
				</Notice>
			) : null}
			{ready && snapshot.persistenceError !== undefined ? (
				<Notice
					icon={alert}
					tone="danger"
					title={text("client.notices.storage-title")}
					action={
						<Button size="sm" onClick={props.onFlush}>
							{text("client.notices.retry-storage")}
						</Button>
					}
				>
					{text("client.notices.storage-body")}
				</Notice>
			) : null}
			{ready && (snapshot.deviceError !== undefined || snapshot.timerError !== undefined) ? (
				<Notice tone="warning" icon={timerIcon}>
					{text("client.notices.alerts-unavailable")}
				</Notice>
			) : null}
			{ready && Object.values(snapshot.alertStatus).includes("inexact") ? (
				<Notice
					tone="warning"
					icon={timerIcon}
					action={
						snapshot.canAllowExactAlerts ? (
							<Button size="sm" variant="secondary" onClick={props.onAllowExactAlerts}>
								{text("client.notices.allow-alerts")}
							</Button>
						) : undefined
					}
				>
					{text("client.notices.alerts-inexact")}
				</Notice>
			) : null}
			{snapshot.status === "ready" && draft?.submission !== undefined ? (
				<SubmissionNotice
					saved={saved}
					onSave={props.onSave}
					unconfirmed={props.unconfirmed}
					onSaveAgain={props.onSaveAgain}
					onDiscard={props.onDiscardUnconfirmed}
					saving={isWorkoutEditorSaving(snapshot)}
					template={draft.submission.data.kind === "template"}
				/>
			) : null}
			{ready && exercises.isError ? (
				<Notice
					icon={alert}
					tone="danger"
					title={text("client.notices.exercises-title")}
					action={
						<Button size="sm" variant="secondary" onClick={exercises.refetch}>
							{text("common.action.try-again")}
						</Button>
					}
				>
					{text("client.notices.exercises-body")}
				</Notice>
			) : null}
			{ready && props.live && props.compact && props.measurementError ? (
				<Notice
					icon={alert}
					tone="warning"
					action={
						<Button size="sm" variant="secondary" onClick={props.onRetryMeasurements}>
							{text("common.action.try-again")}
						</Button>
					}
				>
					{text("client.measurements.load-failed")}
				</Notice>
			) : null}
		</MotionList>
	);
}

function SubmissionNotice(props: {
	readonly saving: boolean;
	readonly template: boolean;
	readonly onSave: () => void;
	readonly unconfirmed: boolean;
	readonly onDiscard: () => void;
	readonly onSaveAgain: () => void;
	readonly saved: undefined | SavedEntityId;
}) {
	const text = useFitnessMessages();
	if (props.saved !== undefined) {
		return (
			<Notice
				tone="success"
				icon={<AppIcon name="circle-check" />}
				title={text("client.notices.saved", { target: props.template ? "template" : "workout" })}
				action={
					<Button size="sm" onClick={props.onSave} disabled={props.saving}>
						{text("common.action.try-again")}
					</Button>
				}
			>
				{text("client.notices.cleanup-unfinished")}
			</Notice>
		);
	}
	if (props.unconfirmed) {
		return (
			<Notice
				icon={alert}
				tone="warning"
				title={text("client.notices.save-unconfirmed-title", {
					target: props.template ? "template" : "workout",
				})}
				action={
					<div className="flex flex-wrap gap-1.5">
						<Button size="sm" variant="secondary" onClick={props.onSaveAgain}>
							{text("client.notices.save-again")}
						</Button>
						<Button size="sm" variant="dangerGhost" onClick={props.onDiscard}>
							{text("client.notices.discard-unconfirmed")}
						</Button>
					</div>
				}
			>
				{text("client.notices.save-unconfirmed-body")}
			</Notice>
		);
	}
	return (
		<Notice
			tone="info"
			icon={<AppIcon name="refresh-cw" />}
			title={props.saving ? text("client.notices.saving") : text("client.notices.save-unfinished")}
			action={
				<Button size="sm" onClick={props.onSave} disabled={props.saving}>
					{text("common.action.try-again")}
				</Button>
			}
		>
			{props.saving ? null : text("client.notices.submission-fixed")}
		</Notice>
	);
}
