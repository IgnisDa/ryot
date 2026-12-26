import { createUuid } from "@ryot-io/plugin-client-sdk/plugin";
import { useRyotSchedule } from "@ryot-io/plugin-client-sdk/react";
import { Button, Card, EmptyState, Skeleton } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";

import { useFitnessMessages } from "../messages";
import { defaultWorkoutName, emptyWorkoutDraft } from "./actions";
import { toIso } from "./clock";
import type { EditorModel } from "./use-editor-model";

export function EditorStates(props: { readonly editor: EditorModel }) {
	const text = useFitnessMessages();
	const schedule = useRyotSchedule();
	const { actions, context, request } = props.editor;
	const { saved, snapshot, controller } = props.editor.session;
	const start = (template: boolean) => {
		if (context !== undefined) {
			const now = toIso(schedule.now());
			actions.run(
				controller.start(
					emptyWorkoutDraft({
						now,
						template,
						id: createUuid(),
						settings: context.settings,
						name: defaultWorkoutName(text, { now, template, timeZone: context.timeZone }),
					}),
				),
			);
		}
	};
	return (
		<>
			{snapshot.status === "loading" ? (
				<EditorSkeleton label={text("client.editor.recovering")} />
			) : null}
			{request.preparing ? <EditorSkeleton label={text("client.editor.preparing")} /> : null}
			{context === undefined &&
			snapshot.contextError === undefined &&
			snapshot.status !== "loading" ? (
				<EditorSkeleton label={text("client.editor.loading-settings")} />
			) : null}
			{snapshot.status === "empty" && saved === undefined && !request.requested ? (
				<EmptyState
					title={text("client.editor.empty-title")}
					icon={<AppIcon size="lg" name="dumbbell" />}
					action={
						<div className="grid w-72 max-w-full gap-2">
							<Button size="lg" onClick={() => start(false)} disabled={context === undefined}>
								{text("client.home.start-empty")}
							</Button>
							<Button variant="secondary" disabled={!context?.pro} onClick={() => start(true)}>
								<AppIcon name="layers-3" />
								{text("client.home.setup.template-action")}
							</Button>
							{context !== undefined && !context.pro ? (
								<p className="text-label text-text-muted">{text("client.editor.templates-pro")}</p>
							) : null}
						</div>
					}
				/>
			) : null}
		</>
	);
}

function EditorSkeleton(props: { readonly label: string }) {
	return (
		<div role="status" className="grid gap-3" aria-label={props.label}>
			<Skeleton className="h-6 w-3/5" />
			{[0, 1].map((index) => (
				<Card key={index} className="grid gap-2.5">
					<div className="flex items-center gap-2.5">
						<Skeleton className="size-10 rounded-md" />
						<div className="grid flex-1 gap-1.5">
							<Skeleton className="h-3.5 w-2/3" />
							<Skeleton className="h-2.5 w-2/5" />
						</div>
					</div>
					<Skeleton className="h-9 pointer-coarse:h-11" />
					<Skeleton className="h-9 pointer-coarse:h-11" />
				</Card>
			))}
		</div>
	);
}
