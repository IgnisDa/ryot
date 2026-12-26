import type {
	ProviderDetailsRelatedEntity,
	ProviderDetailsRelatedEntityGroup,
} from "@ryot-io/plugin-backend-sdk/provider";
import { asRecord, numberValue } from "@ryot-io/plugin-backend-sdk/wire";

export const isCreditInventoryArray = (value: unknown, idField: string) =>
	Array.isArray(value) &&
	value.every((item: unknown) => numberValue(asRecord(item)?.[idField]) !== null);

export const creditInventory = (
	relationshipSchemaSlug: string,
	entities: undefined | readonly ProviderDetailsRelatedEntity[],
	unavailable?: string,
): readonly ProviderDetailsRelatedEntityGroup[] => {
	if (entities === undefined && unavailable === undefined) {
		return [];
	}
	return [
		{
			direction: "incoming",
			relationshipSchemaSlug,
			entities: entities ?? [],
			synchronization: "authoritative",
			coverage:
				unavailable === undefined
					? { status: "complete" }
					: { reason: unavailable, status: "source-limited" },
		},
	];
};
