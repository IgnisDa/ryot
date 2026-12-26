import { Schema } from "effect";

import { strictStruct } from "../../../schema/utils";
import { parseVersion } from "../../system/version";
import { PluginClientEntry } from "./client";
import { PluginConfigSchema } from "./config-schema";
import { PluginEntitySchema, PluginMembership, PluginRelationshipSchema } from "./entity-schemas";
import { PluginFold } from "./folds";
import { PluginHook } from "./hooks";
import { PluginHttpOrigins, PluginHttpRateLimits } from "./http";
import { PluginImportSource } from "./import-sources";
import { PluginIntegrationProvider, PluginOAuthProvider } from "./integrations";
import { PluginDependencies, PluginMetadata } from "./metadata";
import { pluginManifestSlug } from "./primitives";
import { PluginUserSettingsSchema } from "./property-schemas";
import {
	PluginCalendarSource,
	PluginDocumentQuery,
	PluginQuery,
	PluginSavedView,
	PluginStartingPoint,
} from "./queries";
import {
	PluginCron,
	PluginOperation,
	PluginProvider,
	PluginScript,
	PluginUserBootstrap,
	PluginWorkflow,
} from "./scripts";
import { PluginSignalSchedule, PluginSignalSchema } from "./signals";

const PLUGIN_AGENT_INSTRUCTIONS_MAX_LENGTH = 2_000;

const PluginManifestAuthoredFields = {
	metadata: PluginMetadata,
	crons: Schema.Array(PluginCron),
	configSchema: PluginConfigSchema,
	httpRateLimits: PluginHttpRateLimits,
	savedViews: Schema.Array(PluginSavedView),
	client: Schema.optional(PluginClientEntry),
	httpOrigins: Schema.optional(PluginHttpOrigins),
	signalSchemas: Schema.Array(PluginSignalSchema),
	entitySchemas: Schema.Array(PluginEntitySchema),
	userBootstrap: Schema.Array(PluginUserBootstrap),
	dependencies: Schema.optional(PluginDependencies),
	relationshipSchemas: Schema.Array(PluginRelationshipSchema),
	memberships: Schema.optional(Schema.Array(PluginMembership)),
	userSettingsSchema: Schema.optional(PluginUserSettingsSchema),
	oauthProviders: Schema.optional(Schema.Array(PluginOAuthProvider)),
	calendarSources: Schema.optional(Schema.Array(PluginCalendarSource)),
	signalSchedules: Schema.optional(Schema.Array(PluginSignalSchedule)),
	queries: Schema.optional(Schema.Record(Schema.NonEmptyString, PluginDocumentQuery)),
	startingPoints: Schema.optional(Schema.Record(pluginManifestSlug, PluginStartingPoint)),
	agentInstructions: Schema.optional(
		Schema.NonEmptyString.check(Schema.isMaxLength(PLUGIN_AGENT_INSTRUCTIONS_MAX_LENGTH)),
	),
};

export const AuthoredPluginManifestFields = strictStruct(PluginManifestAuthoredFields);

/** The Ryot release whose `ryot plugin build` wrote the manifest. */
const PluginManifestRelease = Schema.String.check(
	Schema.makeFilter((release) =>
		parseVersion(release) === undefined ? "Expected a Ryot release version" : true,
	),
);

/**
 * The manifest entries `ryot plugin build` derives from definitions and its own release; an authored
 * manifest declares none.
 */
const PluginManifestDerivedFields = {
	hooks: Schema.Array(PluginHook),
	folds: Schema.Array(PluginFold),
	ryotRelease: PluginManifestRelease,
	scripts: Schema.Array(PluginScript),
	workflows: Schema.Array(PluginWorkflow),
	providers: Schema.Array(PluginProvider),
	operations: Schema.Array(PluginOperation),
	importSources: Schema.Array(PluginImportSource),
	integrationProviders: Schema.Array(PluginIntegrationProvider),
};

export const DERIVED_MANIFEST_KEYS = Object.keys(PluginManifestDerivedFields);

export const PluginManifestFields = strictStruct({
	...PluginManifestAuthoredFields,
	...PluginManifestDerivedFields,
	queries: Schema.optional(Schema.Record(Schema.NonEmptyString, PluginQuery)),
});
