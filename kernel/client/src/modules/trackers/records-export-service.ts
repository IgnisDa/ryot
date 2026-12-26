import {
	TrackerDefinition,
	TrackerEntry,
	TrackerField,
	TrackerItem,
} from "@ryot-io/contract/modules/applications/trackers";
import { Message } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { DateTime, Effect, Schema } from "effect";

import { AuthenticatedApi, bindAuthenticatedGroup } from "#/api/authenticated";
import { defineKernelMutation, type KernelOperationContext } from "#/host-services";
import { FileDownloads } from "#/modules/downloads/file";

import { pageInput, type TrackerPageData, trackerPageParam } from "./records-service";

export const RecordsDocument = Schema.fromJsonString(
	Schema.Struct({
		exportedAt: Schema.String,
		fields: Schema.Array(TrackerField),
		items: Schema.Array(
			Schema.Struct({ id: TrackerItem.fields.id, name: TrackerItem.fields.name }),
		),
		tracker: Schema.Struct({
			id: TrackerDefinition.fields.id,
			name: TrackerDefinition.fields.name,
			retired: TrackerDefinition.fields.retired,
			itemName: TrackerDefinition.fields.itemName,
			entryName: TrackerDefinition.fields.entryName,
		}),
		entries: Schema.Array(
			Schema.Struct({
				id: TrackerEntry.fields.id,
				itemId: TrackerEntry.fields.itemId,
				answers: TrackerEntry.fields.answers,
				localDate: TrackerEntry.fields.localDate,
				occurredAt: TrackerEntry.fields.occurredAt,
			}),
		),
	}),
);

export class RecordsExportError extends Schema.TaggedError<
	RecordsExportError,
	{ readonly brand: unique symbol }
>()("RecordsExportError", { reason: Message }) {}

const consistent = (pages: readonly TrackerPageData[], definition: TrackerDefinition) => {
	const items = pages.flatMap((page) => page.items);
	const entries = pages.flatMap((page) => page.entries);
	const itemIds = new Set(items.map(({ id }) => id));
	return (
		pages.every((page) => page.definition.revision === definition.revision) &&
		itemIds.size === items.length &&
		new Set(entries.map(({ id }) => id)).size === entries.length &&
		entries.every(({ itemId }) => itemIds.has(itemId))
	);
};

const encodeDocument = Schema.encodeEffect(RecordsDocument);

export const exportRecordsMutation = defineKernelMutation(
	({
		input,
		hostServices,
	}: KernelOperationContext<{ readonly fileName: string; readonly trackerId: string }>) =>
		Effect.gen(function* () {
			const runApplications = bindAuthenticatedGroup(
				hostServices.runtime.runSync(AuthenticatedApi),
				"applications",
			);
			const read = (offset: number | undefined) =>
				runApplications(hostServices.scope, (group) =>
					group.trackerPage({ query: pageInput({ trackerId: input.trackerId }, offset) }),
				);
			const first = yield* read(trackerPageParam);
			const pages = [first];
			let offset = first.nextItems ?? first.nextEntries;
			while (offset !== null) {
				const page = yield* read(offset);
				pages.push(page);
				offset = page.nextItems ?? page.nextEntries;
			}
			const { definition } = first;
			if (!consistent(pages, definition)) {
				return yield* new RecordsExportError({
					reason: kernelMessage("client.records-export.changed"),
				});
			}
			const json = yield* encodeDocument({
				fields: definition.fields,
				exportedAt: DateTime.formatIso(yield* DateTime.now),
				items: pages.flatMap((page) => page.items.map(({ id, name }) => ({ id, name }))),
				tracker: {
					id: definition.id,
					name: definition.name,
					retired: definition.retired,
					itemName: definition.itemName,
					entryName: definition.entryName,
				},
				entries: pages.flatMap((page) =>
					page.entries.map(({ id, itemId, answers, localDate, occurredAt }) => ({
						id,
						itemId,
						answers,
						occurredAt,
						...(localDate === undefined ? {} : { localDate }),
					})),
				),
			});
			return yield* hostServices.runtime
				.runSync(FileDownloads)
				.download({
					fileName: `${input.fileName}.json`,
					source: new Blob([json], { type: "application/json" }),
				});
		}).pipe(
			Effect.catchIf(
				(error) => !(error instanceof RecordsExportError),
				() =>
					Effect.fail(
						new RecordsExportError({ reason: kernelMessage("client.records-export.failed") }),
					),
			),
		),
);
