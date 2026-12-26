import { Schema } from "@ryot-io/plugin-kit/effect";
import { LocalMessage } from "@ryot-io/plugin-kit/messages";

export class WorkoutEditorPrepareError extends Schema.TaggedError<
	WorkoutEditorPrepareError,
	{ readonly brand: unique symbol }
>()("WorkoutEditorPrepareError", { reason: LocalMessage }) {}
