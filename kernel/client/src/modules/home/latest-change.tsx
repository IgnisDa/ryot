import type { ApplicationHome } from "@ryot-io/contract/modules/applications/schemas";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation, useRyotQuery, useRyotSchedule } from "@ryot-io/plugin-client-sdk/react";
import { Button, Dialog, Notice, RowGroup } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import { Effect } from "effect";
import { useRef, useState } from "react";

import { editHomeMutation, type HomeEdit, homeEditFailure, homeQuery } from "./service";

export function UndoLatestChange(props: { readonly readOnly: boolean }) {
	const t = useT();
	const schedule = useRyotSchedule();
	const home = useRyotQuery(homeQuery);
	const mutation = useRyotMutation(editHomeMutation);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const [approved, setApproved] = useState<null | typeof ApplicationHome.Type>(null);
	const [edit, setEdit] = useState<null | HomeEdit>(null);
	const [failed, setFailed] = useState(false);
	const [outcome, setOutcome] = useState<null | "undone" | "changed">(null);
	const data = home.data;

	const close = () => {
		setApproved(null);
		setEdit(null);
		setFailed(false);
	};
	const confirm = (latest: typeof ApplicationHome.Type) => {
		const submission: HomeEdit = edit ?? {
			kind: "undo",
			idempotencyKey: createUuid(),
			expectedRevision: latest.revision,
			submittedAt: new Date(schedule.now()).toISOString(),
		};
		setEdit(submission);
		setFailed(false);
		void Effect.runPromise(
			mutation.mutateEffect(submission).pipe(
				Effect.match({
					onSuccess: () => {
						close();
						setOutcome("undone");
					},
					onFailure: (error) => {
						const failure = homeEditFailure(error);
						if (failure === "unknown" || failure === "expired") {
							setEdit(failure === "expired" ? null : submission);
							setFailed(true);
							return;
						}
						close();
						setOutcome("changed");
						home.refetch();
					},
				}),
			),
		);
	};

	const tracker = approved?.undoTracker;
	return (
		<>
			{outcome === "undone" ? (
				<Notice tone="success" icon={<AppIcon name="circle-check" />}>
					{t(kernelMessage("client.home.undo-latest.done"))}
				</Notice>
			) : null}
			{outcome === "changed" ? (
				<Notice tone="danger">{t(kernelMessage("client.home.changed"))}</Notice>
			) : null}
			{data === undefined || !data.canUndo || props.readOnly ? null : (
				<RowGroup>
					<button
						type="button"
						ref={triggerRef}
						onClick={() => {
							setOutcome(null);
							setApproved(data);
						}}
						className="flex min-h-14 w-full items-center gap-4 px-4 py-3 text-left transition-colors duration-100 hover:bg-hover motion-reduce:transition-none"
					>
						<AppIcon name="rotate-ccw" className="shrink-0 text-text-muted" />
						<span className="grid min-w-0 flex-1">
							<span className="text-body font-medium text-text">
								{t(kernelMessage("client.home.undo-latest"))}
							</span>
							{data.undoTracker === undefined ? null : (
								<span className="text-label text-text-muted">
									{t(kernelMessage("client.home.undo-latest.tracker", data.undoTracker))}
								</span>
							)}
						</span>
					</button>
				</RowGroup>
			)}
			{approved === null ? null : (
				<Dialog
					kind="alert"
					onClose={close}
					closeButton={false}
					triggerRef={triggerRef}
					dismissible={!mutation.isPending}
					closeLabel={t(kernelMessage("common.action.close"))}
					title={t(kernelMessage("client.home.undo-latest.confirm-title"))}
					description={t(
						kernelMessage("client.home.undo-latest.confirm-detail", {
							name: tracker?.name ?? "",
							kind: tracker?.kind ?? "home",
						}),
					)}
					footer={
						<>
							<Button variant="ghost" onClick={close} disabled={mutation.isPending}>
								{t(kernelMessage("common.action.cancel"))}
							</Button>
							<Button loading={mutation.isPending} onClick={() => confirm(approved)}>
								{t(kernelMessage("client.home.undo"))}
							</Button>
						</>
					}
				>
					{failed ? (
						<p role="alert" className="text-body text-danger">
							{t(kernelMessage("client.home.edit-failed"))}
						</p>
					) : undefined}
				</Dialog>
			)}
		</>
	);
}
