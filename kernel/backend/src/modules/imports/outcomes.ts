import type { LifecycleCommand } from "@ryot-io/contract/modules/automations/lifecycle";
import type {
	IngestionOutcome,
	IngestionSummary,
} from "@ryot-io/contract/modules/imports/ingestion";
import type { GenericImportWriteItem } from "@ryot-io/plugin-backend-sdk/imports";
import { jsonValueEquals, stableStringify } from "@ryot-io/ts-utils/json";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";

export const ingestionItemIdentity = (
	runId: LifecycleCommand["causation"]["importRunId"],
	operationId: string,
) => stableStringify(["ingestion", runId, operationId]);

const ingestionOperationCommand = <Command extends LifecycleCommand>(
	command: Command,
	operationId: string,
): Command => ({
	...command,
	itemIdentity: ingestionItemIdentity(command.causation.importRunId, operationId),
});

const genericImportRecordOperationId = (item: GenericImportWriteItem) =>
	item.entities.find((entity) => entity.alias === item.subjectEntityAlias)?.operationId ??
	item.recordId;

export const genericImportRecordCommand = <Command extends LifecycleCommand>(
	command: Command,
	item: GenericImportWriteItem,
): Command => ingestionOperationCommand(command, genericImportRecordOperationId(item));

export const genericImportOperationIdentity = (
	runId: LifecycleCommand["causation"]["importRunId"],
	item: GenericImportWriteItem,
	operationId: string,
) => `${ingestionItemIdentity(runId, genericImportRecordOperationId(item))}:${operationId}`;

export const genericImportOperationCommand = <Command extends LifecycleCommand>(
	command: Command,
	item: GenericImportWriteItem,
	operationId: string,
): Command => ({
	...command,
	itemIdentity: genericImportOperationIdentity(command.causation.importRunId, item, operationId),
});

export const summarizeIngestionOutcomes = (
	outcomes: ReadonlyArray<Pick<IngestionOutcome, "unit" | "result" | "recordKind">>,
): IngestionSummary => {
	const summary: Array<IngestionSummary[number]> = [];
	for (const outcome of outcomes) {
		let row = summary.find(
			(value) =>
				value.recordKind === outcome.recordKind && jsonValueEquals(value.unit, outcome.unit),
		);
		if (!row) {
			row = {
				unit: outcome.unit,
				recordKind: outcome.recordKind,
				counts: { created: 0, updated: 0, skipped: 0, unchanged: 0, unsuccessful: 0 },
			};
			summary.push(row);
		}
		const index = summary.indexOf(row);
		summary[index] = {
			...row,
			counts: { ...row.counts, [outcome.result]: row.counts[outcome.result] + 1 },
		};
	}
	return summary.sort(
		(a, b) =>
			compareCodeUnits(a.recordKind, b.recordKind) ||
			compareCodeUnits(stableStringify(a.unit), stableStringify(b.unit)),
	);
};
