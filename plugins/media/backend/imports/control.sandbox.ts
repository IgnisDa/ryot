import { listZipEntries } from "@ryot-io/plugin-backend-sdk/fflate";
import { readArtifactRange } from "@ryot-io/plugin-backend-sdk/filesystem";
import { ImportPipelineError } from "@ryot-io/plugin-backend-sdk/imports";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { JsonValue } from "@ryot-io/plugin-kit/schema";

import { MediaControlInput, MediaControlOutput } from "./references";

export default defineOperation({
	slug: "import.control",
	input: MediaControlInput,
	output: MediaControlOutput,
	name: "Read media import settings and archive directory",
	run: (input) =>
		Effect.gen(function* () {
			if (input.action === "directory") {
				const directory = yield* listZipEntries({
					limit: 10,
					key: input.key,
					...(input.after === null ? {} : { after: input.after }),
				});
				return { settings: {}, next: directory.next, entries: directory.entries };
			}
			const range = yield* readArtifactRange(0, 16384);
			if (range.size > 16384) {
				return yield* new ImportPipelineError({ message: "Media admitted settings exceed 16 KiB" });
			}
			const settings = yield* Schema.decodeEffect(
				Schema.fromJsonString(Schema.Record(Schema.String, JsonValue)),
			)(new TextDecoder("utf-8", { fatal: true }).decode(range.bytes));
			return { settings, next: null, entries: [] };
		}).pipe(Effect.map((output) => ({ output }))),
});
