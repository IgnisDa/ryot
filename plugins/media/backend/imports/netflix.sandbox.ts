import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";

import { archiveFileName } from "./archives";
import {
	collectMediaCsv,
	compareMediaRecords,
	normalizeMediaRecords,
	readRecordWindow,
	sourceOutput,
	writeSortedRecords,
} from "./collection";
import { MediaSourceInput, MediaSourceOutput, MediaSourceRecord } from "./collection-schemas";
import { missingCsvColumns } from "./helpers";
import { adaptNetflixCsv, netflixColumns, netflixViewingContext } from "./netflix";

const TitleContext = Schema.Struct({
	title: Schema.String,
	preferred: Schema.Literals(["movie", "show"]),
});
const State = Schema.Struct({
	key: Schema.String,
	preferred: Schema.Literals(["movie", "show", ""]),
});
export default defineOperation({
	slug: "import.netflix",
	input: MediaSourceInput,
	output: MediaSourceOutput,
	name: "Collect Netflix export",
	run: (input) =>
		Effect.gen(function* () {
			if (input.action !== "normalize") {
				const file = archiveFileName(input.entry?.name ?? "");
				const profileName =
					typeof input.settings["profileName"] === "string"
						? input.settings["profileName"]
						: undefined;
				return yield* collectMediaCsv(
					"netflix",
					input,
					() => ({ failures: [], entityGroups: [] }),
					missingCsvColumns(netflixColumns(file)),
					"uploadToken",
					(text, itemIndex) => {
						const records = normalizeMediaRecords(
							adaptNetflixCsv({ text, file, profileName, importedAt: input.importedAt }),
							itemIndex,
							"netflix",
						);
						const context =
							file === "ViewingActivity.csv" ? netflixViewingContext({ text, profileName }) : null;
						if (context) {
							records.push({
								itemIndex,
								raw: context,
								eventIndex: 0,
								section: "netflix-context",
								key: JSON.stringify(["netflix-title", context.title]),
							});
						}
						return records.sort(compareMediaRecords);
					},
				);
			}
			let state: typeof State.Type = input.header
				? yield* Schema.decodeEffect(Schema.fromJsonString(State))(input.header)
				: { key: "", preferred: "" };
			const window = yield* readRecordWindow(MediaSourceRecord, input, (record) =>
				Effect.gen(function* () {
					if (record.key !== state.key) {
						state = { preferred: "", key: record.key };
					}
					if ("raw" in record && record.section === "netflix-context") {
						const context = yield* Schema.decodeUnknownEffect(TitleContext)(record.raw);
						state = { key: record.key, preferred: context.preferred };
						return null;
					}
					const group = record.group;
					return group?.entityRef.kind === "unresolved" &&
						group.events.some(
							(event) => event.eventSchemaSlug === "review" || event.eventSchemaSlug === "backlog",
						) &&
						state.preferred
						? {
								...record,
								group: {
									...group,
									entityRef: { ...group.entityRef, entitySchemaSlug: state.preferred },
								},
							}
						: record;
				}),
			);
			return yield* sourceOutput({
				...(yield* writeSortedRecords(window.records)),
				done: window.done,
				offset: window.offset,
				itemIndex: window.itemIndex,
				header: yield* Schema.encodeEffect(Schema.fromJsonString(State))(state),
			});
		}).pipe(Effect.map((output) => ({ output }))),
});
