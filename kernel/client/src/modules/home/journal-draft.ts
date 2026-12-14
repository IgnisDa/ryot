import { JournalNote } from "@ryot-io/contract/modules/applications/trackers";
import { Option, Schema } from "effect";

import { type ApiScope, apiScopeKey } from "#/api/scope";

const draft = Schema.fromJsonString(Schema.Union([JournalNote, Schema.String]));
const decode = Schema.decodeUnknownOption(draft);
const encode = Schema.encodeOption(draft);
export const journalDraftKey = (scope: ApiScope) => "ryot:today-note:" + apiScopeKey(scope);
export function readJournalDraft(key: string) {
	try {
		return Option.getOrElse(decode(globalThis.sessionStorage.getItem(key)), () => "");
	} catch {
		return "";
	}
}
export function writeJournalDraft(key: string, value: string | typeof JournalNote.Type) {
	try {
		if (value === "") {
			globalThis.sessionStorage.removeItem(key);
			return;
		}
		Option.map(encode(value), (raw) => globalThis.sessionStorage.setItem(key, raw));
	} catch {
		return;
	}
}

const decodeHidden = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(Schema.String)));
export function readHiddenTitles(key: string) {
	try {
		return Option.getOrElse(
			decodeHidden(globalThis.sessionStorage.getItem(key + ":hidden")),
			() => [],
		);
	} catch {
		return [];
	}
}
export function writeHiddenTitles(key: string, ids: readonly string[]) {
	try {
		if (ids.length) {
			globalThis.sessionStorage.setItem(key + ":hidden", JSON.stringify(ids));
		} else {
			globalThis.sessionStorage.removeItem(key + ":hidden");
		}
	} catch {
		return;
	}
}
