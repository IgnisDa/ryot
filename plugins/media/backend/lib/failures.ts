import { Schema } from "@ryot-app/plugin-backend-sdk/effect";

import { mediaFailureMessage } from "./error-message";

/** A media-authored failure; host capability failures retain their SandboxHostError channel. */
export class MediaSandboxError extends Schema.TaggedError<
	MediaSandboxError,
	{ readonly brand: unique symbol }
>()("MediaSandboxError", { message: Schema.String }) {}

export const toMediaSandboxError = (error: unknown) =>
	new MediaSandboxError({ message: mediaFailureMessage(error) });
