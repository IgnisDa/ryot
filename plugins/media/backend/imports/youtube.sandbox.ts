import { defineOperation, reject } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";

import { catalogMessage } from "../../shared/messages.generated";
import { archiveFileName } from "./archives";
import { collectMediaCsv, collectMediaJsonRecords, normalizeMediaRecords } from "./collection";
import { MediaSourceInput, MediaSourceOutput } from "./collection-schemas";
import { missingCsvColumns } from "./helpers";
import {
	adaptYoutubeHistoryRow,
	adaptYoutubePlaylistRow,
	adaptYoutubeSubscriptionRow,
	YoutubeTakeoutSettings,
} from "./youtube";
import { youtubeTakeoutFile } from "./youtube-files";

export default defineOperation({
	slug: "import.youtube",
	input: MediaSourceInput,
	output: MediaSourceOutput,
	name: "Collect YouTube export",
	run: (input) =>
		Effect.gen(function* () {
			const settings = yield* Schema.decodeUnknownEffect(YoutubeTakeoutSettings)(input.settings);
			const fileName = archiveFileName(input.entry?.name ?? "");
			const file = youtubeTakeoutFile(fileName);
			const unrecognized = reject(
				catalogMessage("import-failure.unrecognized-file", { file: fileName }),
			);
			if (file?.kind === "history") {
				return yield* collectMediaJsonRecords(input, "uploadToken", (row, itemIndex, context) => {
					const adapted = adaptYoutubeHistoryRow(row, settings, context);
					return adapted === null
						? unrecognized
						: Effect.succeed({
								context: adapted.openedAt,
								records: normalizeMediaRecords(adapted.result, itemIndex, "youtube"),
							});
				});
			}
			if (file?.kind === "playlist") {
				return yield* collectMediaCsv(
					"youtube",
					input,
					(text) => adaptYoutubePlaylistRow(text, file.name, settings),
					missingCsvColumns(["Video ID"]),
				);
			}
			if (file?.kind === "subscriptions") {
				return yield* collectMediaCsv(
					"youtube",
					input,
					(text) => adaptYoutubeSubscriptionRow(text, settings),
					missingCsvColumns(["Channel Id", "Channel Title"]),
				);
			}
			return yield* file === null
				? unrecognized
				: reject(catalogMessage("import-failure.youtube-html"));
		}).pipe(Effect.map((output) => ({ output }))),
});
