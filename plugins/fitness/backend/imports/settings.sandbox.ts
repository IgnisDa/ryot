import { readArtifactRange } from "@ryot-app/plugin-backend-sdk/filesystem";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";
import { Effect, Schema } from "@ryot-app/plugin-kit/effect";
import { JsonValue } from "@ryot-app/plugin-kit/schema";

import { FitnessSettingsInput, FitnessSettingsOutput } from "./settings";

export default defineOperation({
	slug: "import.settings",
	input: FitnessSettingsInput,
	output: FitnessSettingsOutput,
	name: "Read admitted Fitness settings",
	run: (_input) =>
		Effect.gen(function* () {
			const range = yield* readArtifactRange(0, 16384);
			if (range.size > 16384) {
				throw new Error("Fitness admitted settings exceed 16 KiB");
			}
			const settings = yield* Schema.decodeEffect(
				Schema.fromJsonString(Schema.Record(Schema.String, JsonValue)),
			)(new TextDecoder("utf-8", { fatal: true }).decode(range.bytes));
			const timezone = settings["timezone"];
			if (typeof timezone !== "string" || !timezone.trim()) {
				throw new Error("Import job is missing timezone");
			}
			return { timezone: timezone.trim() };
		}).pipe(Effect.map((output) => ({ output }))),
});
