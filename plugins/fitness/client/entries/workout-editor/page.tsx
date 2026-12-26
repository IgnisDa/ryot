import { createUuid, usePluginLocation, usePluginParams } from "@ryot-io/plugin-client-sdk/plugin";
import { useRyot, useRyotSchedule } from "@ryot-io/plugin-client-sdk/react";
import { Effect } from "@ryot-io/plugin-kit/effect";
import type { LocalMessage } from "@ryot-io/plugin-kit/messages";
import { useCallback } from "react";

import { catalogMessage } from "../../../shared/messages.generated";
import { fitnessRoute, workoutEditorResumeTarget } from "../../../shared/workout-editor-routes";
import { cloneWorkoutEditorSource } from "../../../shared/workout-editor-transformations";
import { useFitnessMessages } from "../../messages";
import { defaultWorkoutName, emptyWorkoutDraft } from "../../workout-editor/actions";
import { toIso } from "../../workout-editor/clock";
import type { WorkoutEditorContext } from "../../workout-editor/controller-types";
import { WorkoutEditorPrepareError } from "../../workout-editor/prepare-error";
import { loadEditorSource } from "../../workout-editor/queries";
import { WorkoutEditorScreen } from "../../workout-editor/screen";

const prepareFailure = (reason: LocalMessage) =>
	Effect.fail(new WorkoutEditorPrepareError({ reason }));

export default function WorkoutEditorPage() {
	const text = useFitnessMessages();
	const client = useRyot();
	const schedule = useRyotSchedule();
	const location = usePluginLocation();
	const params = usePluginParams();
	const pendingAddExerciseId = new URLSearchParams(location.search).get("add") ?? undefined;
	const path = location.kind === "route" ? location.path : "/workout-editor";
	const sourceKind = path.startsWith("/templates/") ? "template" : "workout";
	const entityId = sourceKind === "template" ? params["templateId"] : params["workoutId"];
	const templateCreate = path === "/templates/new" || path.endsWith("/create-template");
	const prepare = (context: WorkoutEditorContext) =>
		Effect.gen(function* () {
			if (templateCreate && !context.pro) {
				return yield* prepareFailure(catalogMessage("client.prepare.pro"));
			}
			const draftId = createUuid();
			if (path === "/workouts/new" || path === "/templates/new") {
				const now = toIso(schedule.now());
				return emptyWorkoutDraft({
					now,
					id: draftId,
					template: templateCreate,
					settings: context.settings,
					name: defaultWorkoutName(text, {
						now,
						template: templateCreate,
						timeZone: context.timeZone,
					}),
				});
			}
			if (entityId === undefined) {
				return yield* prepareFailure(catalogMessage("client.prepare.invalid-action"));
			}
			const source = yield* loadEditorSource(client, { draftId, entityId, kind: sourceKind });
			if (source.kind === "blocked") {
				return yield* prepareFailure(
					catalogMessage("client.prepare.blocked", { kind: sourceKind }),
				);
			}
			if (path.endsWith("/edit")) {
				return source.draft;
			}
			const { mode } = source.draft;
			if (templateCreate) {
				return mode.kind === "historical"
					? cloneWorkoutEditorSource(source.draft, {
							draftId,
							idFor: createUuid,
							kind: "template-create",
							name: source.draft.name,
							sourceWorkoutId: mode.entityId,
						})
					: yield* prepareFailure(catalogMessage("client.prepare.invalid-source"));
			}
			const startedAt = toIso(schedule.now());
			if (mode.kind === "template-edit") {
				return cloneWorkoutEditorSource(source.draft, {
					draftId,
					startedAt,
					kind: "live",
					idFor: createUuid,
					name: source.draft.name,
					templateId: mode.entityId,
				});
			}
			if (mode.kind !== "historical") {
				return yield* prepareFailure(catalogMessage("client.prepare.invalid-source"));
			}
			return cloneWorkoutEditorSource(source.draft, {
				draftId,
				startedAt,
				kind: "repeat",
				idFor: createUuid,
				name: source.draft.name,
				sourceWorkoutId: mode.entityId,
			});
		});
	const started = useCallback(
		() => client.navigation.replace(fitnessRoute("/workout-editor")),
		[client],
	);
	return (
		<WorkoutEditorScreen
			requiresPro={templateCreate}
			target={workoutEditorResumeTarget}
			pendingAddExerciseId={pendingAddExerciseId}
			editingId={path.endsWith("/edit") ? entityId : undefined}
			{...(path === "/workout-editor" ? {} : { prepareDraft: prepare })}
			onStarted={started}
			onSaved={(savedId) => client.navigation.replace({ kind: "entity", entityId: savedId })}
		/>
	);
}
