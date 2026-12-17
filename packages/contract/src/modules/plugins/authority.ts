import { Schema } from "effect";

import { strictStruct } from "../../schema/utils";
import { SANDBOX_HOST_CAPABILITIES } from "../scripts/wire";
import { PluginClientCapability, PluginOperationAuth } from "./manifest";
import { AuthoredSchemaText, ManifestText } from "./manifest-text";
import { PluginPackageReference } from "./references";

export const PLUGIN_ACTIVATION_REVIEW_LIMITS = { impact: 1_000, changes: 5_000 } as const;

const change = <const Kind extends string, Fields extends Schema.Struct.Fields>(
	kind: Kind,
	fields: Fields,
) => strictStruct({ kind: Schema.Literal(kind), ...fields });

const EnteredServerSource = Schema.Union([
	strictStruct({ kind: Schema.Literal("config") }),
	strictStruct({ name: ManifestText, kind: Schema.Literal("import-source") }),
	strictStruct({ name: ManifestText, kind: Schema.Literal("integration") }),
]);

const LifecycleOperation = Schema.Literals(["create", "delete", "update"]);

const PluginReactionTarget = Schema.Union([
	strictStruct({
		entity: AuthoredSchemaText,
		operation: LifecycleOperation,
		resource: Schema.Literal("entity"),
	}),
	strictStruct({
		event: AuthoredSchemaText,
		entity: AuthoredSchemaText,
		operation: LifecycleOperation,
		resource: Schema.Literal("event"),
	}),
	strictStruct({
		operation: LifecycleOperation,
		relationship: AuthoredSchemaText,
		resource: Schema.Literal("relationship"),
	}),
	strictStruct({ entity: ManifestText, resource: Schema.Literal("provider-entity-import") }),
	strictStruct({ signal: ManifestText, resource: Schema.Literal("signal") }),
	strictStruct({
		operation: LifecycleOperation,
		dependency: PluginPackageReference,
		resource: Schema.Literal("dependency"),
		type: Schema.Literals(["entity", "event", "relationship"]),
	}),
]);

/**
 * One way a candidate revision can do more than the active one. Changes name what they affect with
 * the candidate's manifest text, or authored descriptions and titles, never with slugs.
 */
export const PluginAuthorityChange = Schema.Union([
	change("site", { origin: Schema.String }),
	change("entered-server", { source: EnteredServerSource }),
	change("oauth-provider", {
		name: ManifestText,
		sites: Schema.Array(Schema.String),
		scopes: Schema.Array(Schema.String),
	}),
	change("oauth-access", {
		name: ManifestText,
		sites: Schema.Array(Schema.String),
		scopes: Schema.Array(Schema.String),
	}),
	change("schedule", { description: Schema.String }),
	change("infrequent-schedule", {}),
	change("signal-schedule", { signal: ManifestText }),
	change("reaction", { target: PluginReactionTarget, stage: Schema.Literals(["before", "after"]) }),
	change("fold-input", {
		subject: Schema.Union([
			strictStruct({ entity: AuthoredSchemaText }),
			strictStruct({ dependency: PluginPackageReference }),
		]),
	}),
	change("operation", {
		title: Schema.String,
		auth: PluginOperationAuth,
		reason: Schema.Literals(["added", "access"]),
	}),
	change("membership-join", {
		target: ManifestText,
		join: Schema.Literals(["events", "provider-import", "collection-add"]),
	}),
	change("membership-create", { target: ManifestText, entity: ManifestText }),
	change("entity-type", { name: ManifestText }),
	change("event-type", { name: ManifestText, entity: ManifestText }),
	change("relationship-type", { name: ManifestText }),
	change("signal-type", { name: ManifestText }),
	change("provider", { name: ManifestText }),
	change("import-source", { name: ManifestText }),
	change("integration", { name: ManifestText, lot: Schema.Literals(["yank", "sink", "push"]) }),
	change("bootstrap", { description: Schema.String }),
	change("plugin-dependency", { reference: PluginPackageReference }),
	change("plugin-export", { reference: PluginPackageReference }),
	change("client-capability", { capability: PluginClientCapability }),
	change("capability", { capability: Schema.Literals([...SANDBOX_HOST_CAPABILITIES]) }),
]);

export type PluginAuthorityChange = typeof PluginAuthorityChange.Type;

const count = Schema.Int.check(Schema.isGreaterThan(0));

const PropertyImpactFields = {
	count,
	name: ManifestText,
	property: AuthoredSchemaText,
	type: Schema.Literals(["entity", "event", "relationship"]),
};

/**
 * Stored rows a candidate revision's breaking schema changes rewrite or delete on activation. A
 * removed type or property is named with the active revision's manifest text. Rows of other types
 * that deleting a removed type's rows deletes or rewrites are named by that removed type.
 */
export const PluginDataImpact = Schema.Union([
	change("type-removed", {
		count,
		name: ManifestText,
		type: Schema.Literals(["entity", "event", "relationship", "signal"]),
	}),
	change("property-removed", PropertyImpactFields),
	change("values-removed", PropertyImpactFields),
	change("default-backfilled", PropertyImpactFields),
	change("settings-dropped", { count }),
	change("linked-events-removed", { count, name: ManifestText }),
	change("links-removed", { count, name: ManifestText }),
	change("collection-memberships-removed", { count, name: ManifestText }),
	change("references-cleared", { count, name: ManifestText }),
]);

export type PluginDataImpact = typeof PluginDataImpact.Type;

/** What submitted the candidate revision an activation waits on. */
export const PluginActivationSource = Schema.Literals([
	"push",
	"install",
	"update",
	"rebuild",
	"draft",
]);

export type PluginActivationSource = typeof PluginActivationSource.Type;
