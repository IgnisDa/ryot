import { Effect } from "effect";

const ZIP_ENTRY = "PK\u0003\u0004";
const FIRST_ENTRY = "manifest.json";
const NAME_OFFSET = 30;

/** Every backup opens with its manifest, so its first bytes tell it from any other ZIP file. */
export const isBackupFile = (file: Blob) =>
	Effect.promise(() => file.slice(0, NAME_OFFSET + FIRST_ENTRY.length).arrayBuffer()).pipe(
		Effect.map((bytes) => {
			const head = new TextDecoder("latin1").decode(bytes);
			return head.startsWith(ZIP_ENTRY) && head.slice(NAME_OFFSET) === FIRST_ENTRY;
		}),
	);
