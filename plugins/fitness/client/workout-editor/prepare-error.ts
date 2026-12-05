import { Schema } from "@ryot-app/plugin-kit/effect";
import { LocalMessage } from "@ryot-app/plugin-kit/messages";

export class WorkoutEditorPrepareError extends Schema.TaggedError<
	WorkoutEditorPrepareError,
	{ readonly brand: unique symbol }
>()("WorkoutEditorPrepareError", { reason: LocalMessage }) {}
