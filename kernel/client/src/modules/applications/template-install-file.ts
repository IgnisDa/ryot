import { TrackerTemplate } from "@ryot-io/contract/modules/applications/templates";
import { Effect, Schema } from "effect";

const MAX_BYTES = 1024 * 1024;

const decodeTemplate = Schema.decodeUnknownEffect(Schema.fromJsonString(TrackerTemplate));

export type TemplateFileFailure = "invalid" | "too-large";

export const readTemplateFile = (
	file: Blob,
): Effect.Effect<TrackerTemplate, TemplateFileFailure> =>
	file.size > MAX_BYTES
		? Effect.fail("too-large")
		: Effect.tryPromise({
				try: () => file.text(),
				catch: (): TemplateFileFailure => "invalid",
			}).pipe(
				Effect.flatMap((text) =>
					decodeTemplate(text, { onExcessProperty: "error" }).pipe(
						Effect.mapError((): TemplateFileFailure => "invalid"),
					),
				),
			);
