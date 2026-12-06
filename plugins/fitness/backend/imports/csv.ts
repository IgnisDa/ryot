import { Result } from "@ryot-app/plugin-kit/effect";

import { catalogMessage } from "../../shared/messages.generated";

const normalizeCsvHeader = (value: string) => value.toLowerCase().replaceAll(/[^a-z0-9]/g, "");

const csvCell = (row: Record<string, string>, aliases: string[]) => {
	const wanted = new Set(aliases.map(normalizeCsvHeader));
	for (const [header, value] of Object.entries(row)) {
		if (wanted.has(normalizeCsvHeader(header))) {
			const trimmed = value.trim();
			return trimmed.length > 0 ? { header, value: trimmed } : undefined;
		}
	}
	return undefined;
};

export const readCsvCell = (row: Record<string, string>, aliases: string[]) =>
	csvCell(row, aliases)?.value;

export const readRequiredCsvCell = (
	row: Record<string, string>,
	aliases: string[],
	label: string,
) => {
	const value = readCsvCell(row, aliases);
	return value
		? Result.succeed(value)
		: Result.fail(catalogMessage("import-failure.missing-value", { field: label }));
};

export const readOptionalCsvNumber = (row: Record<string, string>, aliases: string[]) => {
	const cell = csvCell(row, aliases);
	if (!cell) {
		return Result.succeed(undefined);
	}
	const parsed = Number(cell.value.includes(".") ? cell.value : cell.value.replace(",", "."));
	return Number.isNaN(parsed)
		? Result.fail(catalogMessage("import-failure.invalid-value", { field: cell.header }))
		: Result.succeed(parsed);
};
