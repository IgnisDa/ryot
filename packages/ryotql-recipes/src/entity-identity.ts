import type { TableReference } from "@ryot-io/contract/modules/ryotql/authored";
import { EntityId, EntitySchemaSlug } from "@ryot-io/contract/schema/brands";
import { Message } from "@ryot-io/i18n/message";
import { column, selectedField } from "@ryot-io/ryotql";
import { Schema } from "effect";

/** `restriction` replaces the withheld name for an app-store reader; see `useEntityName`. */
export const entityIdentitySelection = (entity: TableReference) => ({
	id: selectedField(column(entity, "id"), EntityId),
	name: selectedField(column(entity, "name"), Schema.String),
	schemaSlug: selectedField(column(entity, "entitySchemaSlug"), EntitySchemaSlug),
	restriction: selectedField(column(entity, "restriction"), Schema.NullOr(Message)),
});
