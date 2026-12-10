import type { TableReference } from "@ryot-io/contract/modules/ryotql/authored";
import { EntityId, EntitySchemaSlug } from "@ryot-io/contract/schema/brands";
import { column, selectedField } from "@ryot-io/ryotql";
import { Schema } from "effect";

export const entityIdentitySelection = (entity: TableReference) => ({
	id: selectedField(column(entity, "id"), EntityId),
	name: selectedField(column(entity, "name"), Schema.String),
	schemaSlug: selectedField(column(entity, "entitySchemaSlug"), EntitySchemaSlug),
});
