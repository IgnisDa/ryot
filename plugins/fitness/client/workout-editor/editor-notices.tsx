import { useRyotViewport } from "@ryot-io/plugin-client-sdk/plugin";
import { useFormatters } from "@ryot-io/plugin-client-sdk/react";
import { Button, MotionList, Notice } from "@ryot-io/plugin-ui-sdk";
import { formatDate } from "@ryot-io/plugin-ui-sdk/datetime";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";

import { useAccountTimeZone } from "../account-time-zone";
import { useFitnessMessages } from "../messages";
import { clockTime } from "./clock";
import { isWorkoutEditorSaving } from "./controller-types";
import type { SavedEntityId } from "./use-editor-actions";
import type { EditorModel } from "./use-editor-model";

const alert = <AppIcon name="circle-alert" />;

const timerIcon = <AppIcon name="timer" />;

export function EditorNotices(props: { readonly editor: EditorModel }) {
	const text = useFitnessMessages();
	const formatters = useFormatters();
	const { compact } = useRyotViewport();
	const timeZone = useAccountTimeZone();
	const { draft, loaded, status, actions, request, session, overlays, exercises, measurement } =
		props.editor;
	const { saved, snapshot, controller } = session;
	const ready = loaded === undefined || snapshot.status !== "ready" ? undefined : snapshot;
	return (
		<MotionList className="grid gap-3 empty:hidden">
			{actions.conflict && draft !== undefined ? (
				<Notice
					icon={alert}
					tone="danger"
					title={text("client.notices.conflict-title")}
					action={
						status.disabled ? undefined : (
							<Button size="sm" variant="secondary" onClick={() => overlays.open("reload")}>
								{text("client.notices.reload")}
							</Button>
						)
					}
				>
					{text("client.notices.conflict-body")}
				</Notice>
			) : null}
			{actions.message === undefined ? null : (
				<Notice
					icon={alert}
					tone="danger"
					action={
						snapshot.status === "empty" && request.requested ? (
							<Button size="sm" variant="secondary" onClick={() => actions.setMessage(undefined)}>
								{text("common.action.try-again")}
							</Button>
						) : undefined
					}
				>
					{actions.message}
				</Notice>
			)}
			{snapshot.contextError === undefined ? null : (
				<Notice
					tone="warning"
					icon={<AppIcon name="refresh-cw" />}
					title={text("client.notices.settings-title")}
					action={
						<Button
							size="sm"
							variant="secondary"
							onClick={() => actions.run(controller.refreshContext())}
						>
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
							<Button size="sm" onClick={() => actions.run(controller.load())}>
								{text("common.action.try-again")}
							</Button>
							<Button size="sm" variant="dangerGhost" onClick={() => overlays.open("discard")}>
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
					{text("client.notices.saved", { target: status.template ? "template" : "workout" })}
				</Notice>
			) : null}
			{loaded !== undefined && status.template ? (
				<Notice
					tone="info"
					icon={<AppIcon name="layers-3" />}
					title={text("client.notices.template-title")}
				>
					{text("client.notices.template-body")}
				</Notice>
			) : null}
			{loaded !== undefined && status.historical ? (
				<Notice
					tone="info"
					icon={<AppIcon name="calendar" />}
					title={text("client.notices.historical-title")}
				>
					{loaded.draft.startedAt === undefined ? null : (
						<p>
							{loaded.draft.endedAt === undefined
								? text("client.notices.historical-when", {
										start: clockTime(formatters, loaded.draft.startedAt, timeZone) ?? "",
										date: formatDate(formatters, "date", loaded.draft.startedAt, timeZone),
									})
								: text("client.notices.historical-when-range", {
										end: clockTime(formatters, loaded.draft.endedAt, timeZone) ?? "",
										start: clockTime(formatters, loaded.draft.startedAt, timeZone) ?? "",
										date: formatDate(formatters, "date", loaded.draft.startedAt, timeZone),
									})}
						</p>
					)}
					<p>{text("client.notices.historical-body")}</p>
				</Notice>
			) : null}
			{loaded !== undefined && status.paused ? (
				<Notice
					tone="warning"
					icon={<AppIcon name="pause" />}
					title={text("client.notices.paused-title")}
					action={
						<Button size="sm" disabled={status.locked} onClick={props.editor.clock.togglePause}>
							{text("client.home.draft-live-resume")}
						</Button>
					}
				>
					{text("client.notices.paused-body")}
				</Notice>
			) : null}
			{ready?.uploading ? (
				<Notice
					tone="info"
					icon={<AppIcon name="refresh-cw" />}
					title={text("client.notices.uploading-title")}
				>
					{text("client.notices.uploading-body")}
				</Notice>
			) : null}
			{ready?.uploadError !== undefined ? (
				<Notice icon={alert} tone="danger" title={text("client.notices.upload-failed-title")}>
					{text("client.notices.upload-failed-body")}
				</Notice>
			) : null}
			{ready?.persistenceError !== undefined ? (
				<Notice
					icon={alert}
					tone="danger"
					title={text("client.notices.storage-title")}
					action={
						<Button size="sm" onClick={() => actions.run(controller.flush())}>
							{text("client.notices.retry-storage")}
						</Button>
					}
				>
					{text("client.notices.storage-body")}
				</Notice>
			) : null}
			{ready?.deviceError !== undefined || ready?.timerError !== undefined ? (
				<Notice tone="warning" icon={timerIcon}>
					{text("client.notices.alerts-unavailable")}
				</Notice>
			) : null}
			{ready !== undefined && Object.values(ready.alertStatus).includes("inexact") ? (
				<Notice
					tone="warning"
					icon={timerIcon}
					action={
						ready.canAllowExactAlerts ? (
							<Button
								size="sm"
								variant="secondary"
								onClick={() => actions.run(controller.allowExactAlerts())}
							>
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
					onSave={() => actions.save()}
					unconfirmed={actions.unconfirmed}
					saving={isWorkoutEditorSaving(snapshot)}
					template={draft.submission.data.kind === "template"}
					onSaveAgain={() => actions.releaseUnconfirmed(() => actions.save())}
					onDiscard={() => actions.releaseUnconfirmed(() => overlays.open("discard"))}
				/>
			) : null}
			{loaded !== undefined && exercises.isError ? (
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
			{loaded !== undefined && status.live && compact && measurement.error ? (
				<Notice
					icon={alert}
					tone="warning"
					action={
						<Button size="sm" variant="secondary" onClick={measurement.retry}>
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
