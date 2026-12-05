import { parse } from "@ryot-app/plugin-backend-sdk/papaparse";

export const parseCsvText = (text: string, delimiter = "") => {
	const normalized = text.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
	if (normalized.length === 0) {
		return { rows: [], headers: [] };
	}
	const result = parse<Record<string, string>>(normalized, {
		delimiter,
		header: true,
		skipEmptyLines: true,
		transform: (value) => value.trim(),
	});
	return { rows: result.data, headers: result.meta.fields ?? [] };
};

/** Offsets just past each complete record in a CSV byte window; at `eof` the last record needs no newline. */
export const csvRecordEnds = (bytes: Uint8Array, eof: boolean) => {
	const ends: number[] = [];
	let quoted = false;
	for (let index = 0; index < bytes.length; index++) {
		const byte = bytes[index];
		if (byte === 34) {
			quoted = !quoted;
		}
		if (!quoted && (byte === 10 || byte === 13)) {
			if (byte === 13 && bytes[index + 1] === 10) {
				index++;
			} else if (byte === 13 && index + 1 === bytes.length && !eof) {
				break;
			}
			ends.push(index + 1);
		}
	}
	if (eof) {
		if (quoted) {
			throw new Error("CSV ends inside a quoted field");
		}
		if (ends.at(-1) !== bytes.length) {
			ends.push(bytes.length);
		}
	}
	return ends;
};
