import type { BrowseField } from "@ryot-io/contract/modules/filters/browse";
import type { Filter } from "@ryot-io/contract/modules/filters/schemas";
import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import {
	type PublishedColumn,
	PublishedValue,
	type ShareField,
} from "@ryot-io/contract/modules/publishing/schemas";
import type { DisplayText } from "@ryot-io/i18n/message";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { Option, Schema } from "effect";

import type { CatalogEntitySchema, UserPlugin } from "#modules/definitions/catalog";

export type PublishedNumbers = Exclude<NonNullable<PublishingQuery>, { readonly kind: "part" }>;
/** A value the owner may show, before a page chooses it. */
export type OfferedField = {
	readonly id: string;
	readonly included: boolean;
	readonly label: DisplayText;
	readonly about: ShareField["about"];
	readonly type: PublishedColumn["type"];
	readonly choices: ReadonlyMap<string, DisplayText>;
	/** The declaration of each entity schema that has the field. */
	readonly declarations: ReadonlyMap<string, SharedBrowseField>;
};
type SchemaIdentity = Pick<CatalogEntitySchema, "slug" | "pluginId">;

type SharedBrowseField = Extract<BrowseField, { readonly kind: "value" | "relationship" }>;

type OfferingSchema = SchemaIdentity &
	Pick<CatalogEntitySchema, "browse" | "packageId" | "isEffective" | "pluginScope">;

type PublishingQuery = Extract<
	NonNullable<PluginManifest["queries"]>[string],
	{ readonly kind: "document" }
>["publishing"];

export const schemaKey = ({ slug, pluginId }: SchemaIdentity) => `${pluginId ?? "kernel"}/${slug}`;

const pluginFieldId = (
	plugin: { readonly packageId: string; readonly scope: UserPlugin["scope"] },
	key: string,
) => `${plugin.scope}:${plugin.packageId}/${key}`;

export const partFieldId = (plugin: Parameters<typeof pluginFieldId>[0], query: string) =>
	`part:${pluginFieldId(plugin, query)}`;

export const collectionFieldId = (collectionId: string, key: string) =>
	`collection:${collectionId}/${key}`;

export const definitionHash = (definition: unknown) => sha256Hex(stableStringify(definition));

/** Fields of the same plugin that share a key become one column across its entity schemas. */
export const offeredFields = (
	schemas: readonly OfferingSchema[],
): ReadonlyMap<string, OfferedField> => {
	const offered = new Map<string, OfferedField>();
	for (const schema of schemas) {
		if (!schema.isEffective || schema.packageId === null || schema.pluginScope === null) {
			continue;
		}
		for (const field of schema.browse?.fields ?? []) {
			if ((field.kind !== "value" && field.kind !== "relationship") || !field.sharing) {
				continue;
			}
			const id = pluginFieldId(
				{ scope: schema.pluginScope, packageId: schema.packageId },
				field.key,
			);
			const current = offered.get(id);
			const { sharing } = field;
			const shownAs = sharing.about === "item" ? sharing.as : undefined;
			const type = field.kind === "relationship" ? "text-list" : (shownAs ?? field.type);
			if (current && current.type !== type) {
				continue;
			}
			offered.set(id, {
				id,
				type,
				about: sharing.about,
				label: current?.label ?? field.label,
				included: sharing.about === "item" && sharing.included === true,
				declarations: new Map([...(current?.declarations ?? []), [schemaKey(schema), field]]),
				choices: new Map([
					...(current?.choices ?? []),
					...("choices" in field
						? field.choices.map(({ value, label }) => [value, label] as const)
						: []),
				]),
			});
		}
	}
	return offered;
};

const decodeValue = Schema.decodeUnknownOption(PublishedValue);

/** Missing values are left out of a row, and a list keeps only its text. */
export const publishedValue = (
	value: unknown,
	type: PublishedColumn["type"],
): null | PublishedValue => {
	if (type === "enum-list" || type === "text-list") {
		const items = Array.isArray(value)
			? value.filter((item) => typeof item === "string" && item !== "")
			: [];
		return items.length > 0 ? items : null;
	}
	if (value === null || value === undefined || value === "") {
		return null;
	}
	if (type === "number" || type === "rating" || type === "year") {
		const number = Number(value);
		return Number.isFinite(number) ? number : null;
	}
	if (type === "date") {
		return typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null;
	}
	return Option.getOrNull(decodeValue(value));
};

/** Zero and false say nothing about most items, so a field with nothing else is not offered. */
export const isFilled = (value: null | undefined | PublishedValue) =>
	value !== null && value !== undefined && value !== false && value !== 0;

export const filterFieldKeys = (filter: Filter | undefined): readonly string[] => {
	if (filter === undefined) {
		return [];
	}
	if ("operator" in filter) {
		return [filter.field];
	}
	return filter.type === "not"
		? filterFieldKeys(filter.filter)
		: filter.filters.flatMap(filterFieldKeys);
};

export const sortFieldKey = (sort: string | undefined) => sort?.replace(/-(?:asc|desc)$/, "");
