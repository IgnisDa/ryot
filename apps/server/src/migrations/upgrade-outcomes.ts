import { quoteSqlString } from "./shared";

export const authoredItemOutcomes = (
	table: "person" | "exercise" | "metadata" | "metadata_group",
	filter = "true",
) => `
	INSERT INTO "upgrade_outcome" (user_id, source_kind, source_id, category, name, status, reason, entity_id)
	SELECT src.created_by_user_id, ${quoteSqlString(table)}, src.id, 'item',
		src.${table === "metadata" || table === "metadata_group" ? "title" : "name"},
		CASE WHEN dest.id IS NULL THEN 'omitted' ELSE 'transferred' END,
		CASE WHEN dest.id IS NULL THEN 'missing' END, dest.id
	FROM "${table}" src
	LEFT JOIN "entity" dest ON dest.id = src.id AND dest.user_id = src.created_by_user_id
	WHERE src.created_by_user_id IS NOT NULL AND (${filter})
	ON CONFLICT DO NOTHING;
`;
