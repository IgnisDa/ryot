import type { TableReference } from "@ryot-app/contract/modules/ryotql/authored";
import { EntityId, EntitySchemaSlug } from "@ryot-app/contract/schema/brands";
import { column, selectedField } from "@ryot-app/ryotql";
import { Schema } from "effect";

export const entityIdentitySelection = (entity: TableReference) => ({
	id: selectedField(column(entity, "id"), EntityId),
	name: selectedField(column(entity, "name"), Schema.String),
	schemaSlug: selectedField(column(entity, "entitySchemaSlug"), EntitySchemaSlug),
});
