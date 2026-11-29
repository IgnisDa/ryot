import {
	createRyotMutation,
	formatError,
	type RyotSubmission,
	submissionInvocation,
	useRyot,
	useRyotSubmission,
	useT,
} from "@ryot-app/plugin-client-sdk/react";
import { EntityId } from "@ryot-app/plugin-kit/schema";
import { DestructiveConfirmation } from "@ryot-app/plugin-ui-sdk";
import { useEffect } from "react";

import { PLUGIN_PACKAGE_ID } from "../shared/plugin-identity";
import {
	WorkoutDeleteInputSchema,
	workoutDeleteOperationSlug,
	WorkoutDeleteOutputSchema,
	workoutTemplateDeleteOperationSlug,
} from "../shared/workout-delete-operations";
import { useFitnessMessages } from "./messages";

const entityKinds = {
	workout: { savedViewSlug: "all-workouts", operationSlug: workoutDeleteOperationSlug },
	template: {
		savedViewSlug: "all-workout-templates",
		operationSlug: workoutTemplateDeleteOperationSlug,
	},
};

type DeleteInput = { readonly entityId: string; readonly kind: keyof typeof entityKinds };

const deleteEntity = createRyotMutation<
	RyotSubmission<DeleteInput>,
	typeof WorkoutDeleteOutputSchema.Type
>(({ input, client }) =>
	client.operations.invoke({
		refreshOnSuccess: false,
		packageId: PLUGIN_PACKAGE_ID,
		output: WorkoutDeleteOutputSchema,
		inputSchema: WorkoutDeleteInputSchema,
		slug: entityKinds[input.input.kind].operationSlug,
		...submissionInvocation({ ...input, input: { entityId: EntityId.make(input.input.entityId) } }),
	}),
);

export function DeleteFitnessEntity(
	props: DeleteInput & { readonly name: string; readonly onClose: () => void },
) {
	const t = useT();
	const text = useFitnessMessages();
	const client = useRyot();
	const deletion = useRyotSubmission(deleteEntity);
	const kind = entityKinds[props.kind];
	useEffect(() => {
		if (deletion.data) {
			client.navigation.replace({
				kind: "saved-view",
				reference: {
					kind: "plugin",
					slug: kind.savedViewSlug,
					pluginId: client.pluginIdentity(PLUGIN_PACKAGE_ID).pluginId,
				},
			});
			client.mutationCompleted.hint();
		}
	}, [client, deletion.data, kind.savedViewSlug]);
	let errorMessage;
	if (deletion.error) {
		errorMessage =
			deletion.status === "retained"
				? text("client.delete.unconfirmed")
				: formatError(t, deletion.error, text("client.delete.not-deleted"));
	}
	return (
		<DestructiveConfirmation
			onClose={props.onClose}
			errorMessage={errorMessage}
			pending={deletion.isPending}
			title={text("client.delete.title", { kind: props.kind })}
			detail={text("client.delete.description", { kind: props.kind, name: props.name })}
			actionLabel={
				deletion.status === "retained"
					? text("client.delete.retry")
					: text("client.delete.action", { kind: props.kind })
			}
			onConfirm={
				deletion.status === "retained"
					? deletion.retry
					: () => deletion.submit({ kind: props.kind, entityId: props.entityId })
			}
		/>
	);
}
