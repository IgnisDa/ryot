import { Cause, Exit, Option } from "effect";
import type { Workflow } from "effect/workflow";

export const workflowRunResult = <A, E, Completed extends object>(
	result: Option.Option<Workflow.Result<A, E>>,
	onSuccess: (value: A) => Completed,
) =>
	Option.isNone(result) || result.value._tag === "Suspended"
		? { status: "pending" as const }
		: Exit.match(result.value.exit, {
				onSuccess: (value) => ({ status: "completed" as const, ...onSuccess(value) }),
				onFailure: (cause) => ({
					status: "failed" as const,
					error: Option.match(Cause.findErrorOption(cause), {
						onSome: String,
						onNone: () => Cause.pretty(cause).slice(0, 500),
					}),
				}),
			});
