import { EntityEditorScreen } from "@ryot-io/plugin-client-sdk/entity-editor";
import {
	usePluginLocation,
	usePluginParams,
	usePluginSearch,
} from "@ryot-io/plugin-client-sdk/plugin";
import { useRyot } from "@ryot-io/plugin-client-sdk/react";

import { PLUGIN_PACKAGE_ID } from "../../../shared/plugin-identity";
import { workoutEditorResumeTarget } from "../../../shared/workout-editor-routes";

export default function ExerciseEditorPage() {
	const client = useRyot();
	const params = usePluginParams();
	const search = usePluginSearch();
	const location = usePluginLocation();
	const exerciseId = params["exerciseId"];
	const seedEntityId = search.get("duplicate") ?? undefined;
	const initialName = search.get("name") ?? undefined;
	const editing = location.kind === "route" && exerciseId !== undefined;
	return (
		<EntityEditorScreen
			entitySchemaSlug="exercise"
			packageId={PLUGIN_PACKAGE_ID}
			onCreated={
				search.get("for") === "workout"
					? (created) =>
							client.navigation.replace({ ...workoutEditorResumeTarget, search: { add: created } })
					: undefined
			}
			mode={
				editing
					? { kind: "edit", entityId: exerciseId }
					: {
							kind: "create",
							...(seedEntityId === undefined ? {} : { seedEntityId }),
							...(initialName === undefined ? {} : { initialName }),
						}
			}
		/>
	);
}
