import { Schema } from "effect";

import { SignalSchemaSlug } from "../../../schema/brands";
import { Entitlement } from "../../../schema/entitlement";
import { strictStruct } from "../../../schema/utils";
import { OutputFieldKey } from "../../ryotql/language";
import { RowSourcePrecision, RowSourceQuery } from "../../ryotql/row-source";
import { AuthoredSavedViewSubject } from "../../saved-views/schemas";
import { ManifestText } from "../manifest-text";
import { pluginManifestSlug, positiveInt } from "./primitives";
import { PluginPropertySchema } from "./property-schemas";

export const PluginSignalAudiencePolicy = Schema.Union([
	strictStruct({ kind: Schema.Literal("actor") }),
	strictStruct({
		kind: Schema.Literal("related_users"),
		relationshipSchemaSlug: Schema.String,
		subjectSide: Schema.Literals(["source", "target"]),
	}),
]);

export type PluginSignalAudiencePolicy = Schema.Schema.Type<typeof PluginSignalAudiencePolicy>;

export const PluginSignalSchema = strictStruct({
	name: ManifestText,
	slug: pluginManifestSlug,
	propertiesSchema: PluginPropertySchema,
	notificationHookSlug: pluginManifestSlug,
	audiencePolicy: PluginSignalAudiencePolicy,
	catalogState: Schema.Literals(["active", "hidden"]),
});

export type PluginSignalSchema = Schema.Schema.Type<typeof PluginSignalSchema>;

export const PluginSignalSchedule = strictStruct({
	dueAt: OutputFieldKey,
	slug: pluginManifestSlug,
	signal: SignalSchemaSlug,
	occurrence: OutputFieldKey,
	precision: RowSourcePrecision,
	subject: AuthoredSavedViewSubject,
	query: Schema.toType(RowSourceQuery),
	delayDays: Schema.optional(positiveInt),
	entitlement: Schema.optional(Entitlement),
	instantAt: Schema.optional(OutputFieldKey),
	properties: Schema.Record(Schema.String, OutputFieldKey),
	freshness: Schema.optional(
		strictStruct({ maxAgeHours: positiveInt, confirmedAt: OutputFieldKey }),
	),
});

export type PluginSignalSchedule = Schema.Schema.Type<typeof PluginSignalSchedule>;
