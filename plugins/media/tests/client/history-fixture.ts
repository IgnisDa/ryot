import type { RyotQLDocument } from "@ryot-io/contract/modules/ryotql/authored";
import type { RyotQLDocument as ExecutableDocument } from "@ryot-io/contract/modules/ryotql/language";

export const historyRow = (
	document: Pick<RyotQLDocument | ExecutableDocument, "queries">,
	kind: "media" | "collection",
	row: Readonly<Record<string, unknown>>,
) => {
	const query = document.queries["history"];
	if (query?.output.type !== "rows") {
		throw new Error("Expected history rows");
	}
	return {
		...Object.fromEntries(
			query.output.fields.flatMap((field) => ("key" in field ? [[field.key, null]] : [])),
		),
		kind,
		...row,
	};
};
