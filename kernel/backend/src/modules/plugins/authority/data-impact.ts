import type { PluginDataImpact } from "@ryot-io/contract/modules/plugins/authority";
import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import type {
	AuthoredSchemaText,
	ManifestText,
} from "@ryot-io/contract/modules/plugins/manifest-text";
import { Effect } from "effect";

import {
	type CascadeDataImpact,
	impactTargetDefinition,
	type SchemaDataImpact,
} from "../packages/schema-evolution";

/** The most stored rows one activation may rewrite or delete. */
export const PLUGIN_DATA_IMPACT_LIMIT = 50_000;

const unnamed = (impact: SchemaDataImpact | CascadeDataImpact) =>
	Effect.die(`A counted ${impact.kind} impact names no declared schema`);

const cascadeImpact = (
	kind: CascadeDataImpact["kind"],
	count: number,
	name: ManifestText,
): PluginDataImpact => {
	if (kind === "links-removed") {
		return { kind, name, count };
	}
	if (kind === "references-cleared") {
		return { kind, name, count };
	}
	if (kind === "linked-events-removed") {
		return { kind, name, count };
	}
	return { kind, name, count };
};

/**
 * Names counted impacts with manifest text. A removed type or property, and the rows a removed
 * type's deletes take with them, are named by `base`, the active revision; everything else by
 * `next`. `baseTextKeys` are the base catalog keys this uses.
 */
export const pluginDataImpact = Effect.fnUntraced(function* (
	base: PluginManifest,
	next: PluginManifest,
	counted: ReadonlyArray<{
		readonly count: number;
		readonly impact: SchemaDataImpact | CascadeDataImpact;
	}>,
) {
	const baseTexts: Array<AuthoredSchemaText> = [];
	const impact = yield* Effect.forEach(
		counted,
		Effect.fnUntraced(function* ({ count, impact: entry }: (typeof counted)[number]) {
			if (entry.kind === "settings-dropped") {
				return { count, kind: entry.kind } satisfies PluginDataImpact;
			}
			if (entry.kind === "type-removed") {
				const removed = impactTargetDefinition(base, entry.target);
				if (removed === undefined) {
					return yield* unnamed(entry);
				}
				baseTexts.push(removed.name);
				return {
					count,
					kind: entry.kind,
					name: removed.name,
					type: entry.target.type,
				} satisfies PluginDataImpact;
			}
			if (!("property" in entry)) {
				const removed = impactTargetDefinition(base, entry.target);
				if (removed === undefined) {
					return yield* unnamed(entry);
				}
				baseTexts.push(removed.name);
				return cascadeImpact(entry.kind, count, removed.name);
			}
			const schema = impactTargetDefinition(next, entry.target);
			const property = impactTargetDefinition(
				entry.kind === "property-removed" ? base : next,
				entry.target,
			)?.propertiesSchema.fields[entry.property];
			if (schema === undefined || property === undefined) {
				return yield* unnamed(entry);
			}
			if (entry.kind === "property-removed") {
				baseTexts.push(property.label);
			}
			return {
				count,
				kind: entry.kind,
				name: schema.name,
				type: entry.target.type,
				property: property.label,
			} satisfies PluginDataImpact;
		}),
	);
	return {
		impact,
		baseTextKeys: baseTexts.flatMap((text) => ("namespace" in text ? [] : [text.key])),
	};
});
