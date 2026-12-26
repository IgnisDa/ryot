import {
	importInternalPropertyNames,
	isImportUploadTokenField,
} from "@ryot-io/contract/modules/imports/schemas";
import { integrationCommonPropertyNames } from "@ryot-io/contract/modules/integrations/schemas";
import { pluginEventGroupIssue } from "@ryot-io/contract/modules/plugins/event-groups";
import type { PluginManifest as PluginManifestValue } from "@ryot-io/contract/modules/plugins/manifest";
import {
	pluginManifestCompatibility,
	upgradePluginManifest,
} from "@ryot-io/contract/modules/plugins/manifest-upgrade";
import type { PluginProjection } from "@ryot-io/contract/modules/plugins/manifest/projections";
import type { PluginScript } from "@ryot-io/contract/modules/plugins/manifest/scripts";
import { duplicateStoredScriptSlug } from "@ryot-io/contract/modules/plugins/provider-inputs";
import {
	type DeclaredDefinitionOwner,
	identityTupleKey,
} from "@ryot-io/contract/modules/plugins/references";
import { PluginConflictError } from "@ryot-io/contract/modules/plugins/schemas";
import { POLICY_SAFE_SANDBOX_CAPABILITIES } from "@ryot-io/contract/modules/scripts/wire";
import { PluginId, PluginPackageId, pluginPackageSegments } from "@ryot-io/contract/schema/brands";
import { validatePropertySchemaDefinition } from "@ryot-io/contract/schema/property-schema-definition";
import { formatPropertyIssues } from "@ryot-io/contract/schema/property-validation";
import { parsePropertyValuesSafe } from "@ryot-io/contract/schema/property-values";
import { kernelDefinitionSource } from "@ryot-io/definitions/kernel-definitions";
import type { SignalSchemaDefinition } from "@ryot-io/definitions/snapshot";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { canonicalRelativePosixPathIssue } from "@ryot-io/ts-utils/path";
import { Cron, Effect, Result, Schema } from "effect";
import { getDomain } from "tldts";

import { parsePropertySchemaInput } from "#modules/definitions/properties/runtime";
import { ServerRelease } from "#platform/build-info";

export class PluginValidationError extends Schema.TaggedError<
	PluginValidationError,
	{ readonly brand: unique symbol }
>()("PluginValidationError", { issues: Schema.Array(Schema.String) }) {}

export const reservedPluginPublishers: ReadonlySet<string> = new Set([
	"ryot",
	"core",
	"admin",
	"kernel",
	"system",
	"ryot-io",
	"official",
]);

// Filter keys are stored in a btree index, whose entries must stay well under PostgreSQL's limit.
const PROJECTION_FILTER_KEY_MAX_LENGTH = 256;
const fail = (issue: string) => new PluginValidationError({ issues: [issue] });

const assertSlug = (kind: string, slug: string) =>
	slug.includes("/") ? Effect.fail(fail(`${kind} slug cannot contain '/': ${slug}`)) : Effect.void;

const assertReference = (kind: string, slug: string, available: ReadonlySet<string>) =>
	available.has(slug)
		? Effect.void
		: Effect.fail(fail(`${kind} references missing definition: ${slug}`));

const ownedSchemaSlugs = (definitions: {
	readonly relationshipSchemas: ReadonlyArray<{ readonly slug: string }>;
	readonly entitySchemas: ReadonlyArray<{
		readonly slug: string;
		readonly propertiesSchema: { readonly fields: object };
		readonly eventSchemas: ReadonlyArray<{ readonly slug: string }>;
	}>;
}) => ({
	entities: new Set(definitions.entitySchemas.map(({ slug }) => slug)),
	relationships: new Set(definitions.relationshipSchemas.map(({ slug }) => slug)),
	eventSlugs: new Set(
		definitions.entitySchemas.flatMap(({ eventSchemas }) => eventSchemas.map(({ slug }) => slug)),
	),
	events: new Set(
		definitions.entitySchemas.flatMap((entitySchema) =>
			entitySchema.eventSchemas.map(({ slug }) => identityTupleKey(entitySchema.slug, slug)),
		),
	),
	properties: new Set(
		definitions.entitySchemas.flatMap(({ slug, propertiesSchema }) =>
			Object.keys(propertiesSchema.fields).map((property) => identityTupleKey(slug, property)),
		),
	),
});

const kernelSchemaSlugs = ownedSchemaSlugs(kernelDefinitionSource());

const assertAutomationScript = (
	kind: string,
	scriptSlug: string,
	scripts: PluginManifestValue["scripts"],
) =>
	scripts.find(({ slug }) => slug === scriptSlug)?.kind === "automation"
		? Effect.void
		: Effect.fail(fail(`${kind} script ${scriptSlug} must be an automation script`));

/**
 * Decodes a recorded manifest (as an archive, a retained revision or a backup stores it) for use, so
 * it is the one call of the upgrade step for that manifest; never pass it a decoded manifest.
 */
export const decodePluginManifest = (input: unknown) =>
	Effect.mapError(
		Effect.fromResult(upgradePluginManifest(input)),
		(issue) => new PluginValidationError({ issues: [issue] }),
	);

const PluginRevisionRequirement = Schema.Union([
	Schema.Struct({ code: Schema.Literal("rebuild-required") }),
	Schema.Struct({ release: Schema.String, code: Schema.Literal("ryot-upgrade-required") }),
]);

export class PluginRevisionIncompatibleError extends Schema.TaggedError<
	PluginRevisionIncompatibleError,
	{ readonly brand: unique symbol }
>()("PluginRevisionIncompatibleError", {
	pluginId: Schema.String,
	requirement: PluginRevisionRequirement,
}) {}

export const incompatibleRevisionConflict = (error: PluginRevisionIncompatibleError) =>
	new PluginConflictError({
		reason: {
			health: "incompatible",
			code: "installation-not-ready",
			pluginId: PluginId.make(error.pluginId),
		},
	});

/**
 * Why Ryot `release` can't run a retained revision's manifest: the release it records, or a manifest
 * that no longer decodes. `undefined` when it runs.
 */
export const retainedManifestIncompatibility = (manifest: unknown, release: string) => {
	const compatibility = pluginManifestCompatibility(manifest, release);
	if (compatibility.code !== "compatible") {
		return compatibility;
	}
	return Result.isFailure(upgradePluginManifest(manifest))
		? { code: "rebuild-required" as const }
		: undefined;
};

/** Decodes a retained revision's manifest, which records the release whose `ryot plugin build` wrote it. */
export const decodeRetainedManifest = Effect.fn("decodeRetainedManifest")(function* (
	manifest: unknown,
	pluginId: string,
) {
	const upgraded = upgradePluginManifest(manifest);
	if (Result.isSuccess(upgraded)) {
		return upgraded.success;
	}
	const compatibility = pluginManifestCompatibility(manifest, yield* ServerRelease);
	return yield* new PluginRevisionIncompatibleError({
		pluginId,
		requirement: compatibility.code === "compatible" ? { code: "rebuild-required" } : compatibility,
	});
});

export const validatePluginScriptEntries = (manifest: PluginManifestValue) =>
	Effect.gen(function* () {
		for (const script of manifest.scripts) {
			const issue = canonicalRelativePosixPathIssue(script.entry);
			if (issue) {
				return yield* fail(`Plugin script entry '${script.entry}' ${issue}`);
			}
		}
		return yield* Effect.void;
	});

export class PluginSurfaceError extends Schema.TaggedError<
	PluginSurfaceError,
	{ readonly brand: unique symbol }
>()("PluginSurfaceError", { surfaces: Schema.Array(Schema.String) }) {}

export class PluginPackageReservedError extends Schema.TaggedError<
	PluginPackageReservedError,
	{ readonly brand: unique symbol }
>()("PluginPackageReservedError", { packageId: PluginPackageId }) {}

const userRejectedCollections = [
	"httpRateLimits",
	"oauthProviders",
] as const satisfies ReadonlyArray<
	{
		[Key in keyof PluginManifestValue]-?: NonNullable<
			PluginManifestValue[Key]
		> extends ReadonlyArray<unknown>
			? Key
			: never;
	}[keyof PluginManifestValue]
>;

export const validatePluginManifestPolicy = (
	manifest: PluginManifestValue,
	policy:
		| { readonly scope: "system" }
		| { readonly scope: "user"; readonly systemPackageIds: ReadonlySet<PluginPackageId> },
) =>
	Effect.gen(function* () {
		if (manifest.userSettingsSchema) {
			const definitionIssues = validatePropertySchemaDefinition(manifest.userSettingsSchema);
			if (definitionIssues.length > 0) {
				return yield* fail(
					`Invalid plugin user settings schema: ${formatPropertyIssues(definitionIssues)}`,
				);
			}
			const defaults = parsePropertyValuesSafe({
				properties: {},
				propertiesSchema: manifest.userSettingsSchema,
			});
			if (!defaults.success) {
				return yield* fail(
					`Plugin user settings must have valid defaults: ${formatPropertyIssues(defaults.issues)}`,
				);
			}
		}
		if (policy.scope === "system") {
			return yield* Effect.void;
		}
		const surfaces = userRejectedCollections.filter((field) => (manifest[field] ?? []).length > 0);
		if (surfaces.length > 0) {
			return yield* new PluginSurfaceError({ surfaces });
		}
		if (
			policy.systemPackageIds.has(manifest.metadata.packageId) ||
			reservedPluginPublishers.has(pluginPackageSegments(manifest.metadata.packageId).publisher)
		) {
			return yield* new PluginPackageReservedError({ packageId: manifest.metadata.packageId });
		}
		return yield* Effect.void;
	});

/** What the plugin offers to shared pages must name its own definitions. */
const validatePublishing = Effect.fnUntraced(function* (manifest: PluginManifestValue) {
	const entities = new Set(manifest.entitySchemas.map(({ slug }) => slug));
	const lists = new Set(
		manifest.savedViews.filter(({ dataSources }) => dataSources !== null).map(({ slug }) => slug),
	);
	const types = new Map<string, string>();
	for (const { browse } of manifest.entitySchemas) {
		for (const field of browse?.fields ?? []) {
			if (field.kind === "sort" || field.kind === "session-event" || field.sharing === undefined) {
				continue;
			}
			const { sharing } = field;
			const year = sharing.about === "item" && sharing.as !== undefined;
			const type = field.kind === "relationship" ? field.kind : field.type;
			if (year && type !== "number") {
				return yield* fail(`Shared browse field ${field.key} must be a number to show a year`);
			}
			if ((types.get(field.key) ?? type) !== type) {
				return yield* fail(`Shared browse field ${field.key} has more than one type`);
			}
			types.set(field.key, type);
		}
	}
	const publishedQuery = (name: string) => {
		const query = manifest.queries?.[name];
		return query?.kind === "document" ? query.publishing : undefined;
	};
	for (const name of Object.keys(manifest.queries ?? {})) {
		const publishing = publishedQuery(name);
		if (publishing?.kind === "part") {
			for (const slug of publishing.entitySchemaSlugs) {
				yield* assertReference(`Published query ${name}`, slug, entities);
			}
		} else if (publishing?.item) {
			yield* assertReference(`Published query ${name}`, publishing.item.entitySchemaSlug, entities);
		}
	}
	for (const [slug, point] of Object.entries(manifest.startingPoints ?? {})) {
		const label = `Starting point ${slug}`;
		for (const section of point.sections) {
			if (section.kind === "list") {
				yield* assertReference(label, section.view, lists);
			} else if (section.kind === "item") {
				yield* assertReference(label, section.entitySchemaSlug, entities);
			} else {
				const publishing = publishedQuery(section.query);
				if (!publishing || publishing.kind === "part" || publishing.item) {
					return yield* fail(`${label} needs published numbers: ${section.query}`);
				}
				const offered = Object.entries(publishing.offered ?? {});
				const chosen = section.arguments ?? {};
				if (
					Object.keys(chosen).length !== offered.length ||
					!offered.every(([key, { choices }]) => choices.some(({ value }) => value === chosen[key]))
				) {
					return yield* fail(`${label} must choose every offered argument of ${section.query}`);
				}
			}
		}
	}
	return yield* Effect.void;
});

export const validatePluginManifestReferences = (manifest: PluginManifestValue) =>
	Effect.gen(function* () {
		for (const declared of manifest.httpOrigins ?? []) {
			const hostname = new URL(declared).hostname;
			if (
				hostname.startsWith("*.") &&
				getDomain(hostname.slice(2), { allowPrivateDomains: true }) === null
			) {
				return yield* fail(`httpOrigins entry ${declared} covers every site of a public suffix`);
			}
		}
		for (const operation of manifest.operations) {
			if (Object.hasOwn(manifest.queries ?? {}, operation.slug)) {
				return yield* fail(`Query and operation share a tool name: ${operation.slug}`);
			}
		}
		const entities = new Set(manifest.entitySchemas.map(({ slug }) => slug));
		const relationships = new Set(manifest.relationshipSchemas.map(({ slug }) => slug));
		const signals = new Set(manifest.signalSchemas.map(({ slug }) => slug));
		for (const [kind, definitions] of [
			["entity schema", manifest.entitySchemas],
			["relationship schema", manifest.relationshipSchemas],
			["signal schema", manifest.signalSchemas],
			["saved view", manifest.savedViews],
			["calendar source", manifest.calendarSources ?? []],
			["provider", manifest.providers],
			["hook", manifest.hooks],
			["import source", manifest.importSources],
			["integration provider", manifest.integrationProviders],
		] as const) {
			const slugs = new Set<string>();
			for (const { slug } of definitions) {
				if (slugs.has(slug)) {
					return yield* fail(`Duplicate ${kind} slug: ${slug}`);
				}
				slugs.add(slug);
			}
		}
		const cronSlugs = new Set<string>();
		const scriptSlugs = new Set<string>();
		const workflowSlugs = new Set<string>();
		const operationSlugs = new Set<string>();
		const userBootstrapSlugs = new Set<string>();
		const userBootstrapEntitySchemas = new Set<string>();
		for (const definition of manifest.entitySchemas) {
			yield* assertSlug("entity schema", definition.slug);
			const groupIssue = pluginEventGroupIssue(definition.eventSchemas);
			if (groupIssue !== undefined) {
				return yield* fail(groupIssue);
			}
			const events = new Set<string>();
			for (const eventSchema of definition.eventSchemas) {
				if (events.has(eventSchema.slug)) {
					return yield* fail(
						`Duplicate event schema slug for ${definition.slug}: ${eventSchema.slug}`,
					);
				}
				events.add(eventSchema.slug);
				yield* assertSlug("event schema", eventSchema.slug);
			}
		}
		for (const definition of manifest.relationshipSchemas) {
			yield* assertSlug("relationship schema", definition.slug);
			for (const slug of [definition.sourceEntitySchemaSlug, definition.targetEntitySchemaSlug]) {
				if (slug !== null) {
					yield* assertReference("Relationship endpoint", slug, entities);
				}
			}
		}
		for (const definition of manifest.signalSchemas) {
			yield* assertSlug("signal schema", definition.slug);
			if (definition.audiencePolicy.kind === "related_users") {
				yield* assertReference(
					"Signal audience",
					definition.audiencePolicy.relationshipSchemaSlug,
					relationships,
				);
			}
			yield* assertReference(
				"Notification hook",
				definition.notificationHookSlug,
				new Set(manifest.hooks.map(({ slug }) => slug)),
			);
		}
		for (const definition of manifest.savedViews) {
			yield* assertSlug("saved view", definition.slug);
		}
		yield* validatePublishing(manifest);
		for (const definition of manifest.calendarSources ?? []) {
			yield* assertSlug("calendar source", definition.slug);
		}
		for (const provider of manifest.providers) {
			yield* assertSlug("provider", provider.slug);
			yield* assertReference(
				"Provider root entity schema",
				provider.rootEntitySchemaSlug,
				entities,
			);
		}
		for (const script of manifest.scripts) {
			yield* assertSlug("script", script.slug);
			scriptSlugs.add(script.slug);
		}
		const duplicateScript = duplicateStoredScriptSlug(manifest.scripts);
		if (duplicateScript !== undefined) {
			return yield* fail(`Duplicate script slug: ${duplicateScript}`);
		}
		for (const entry of manifest.userBootstrap) {
			yield* assertSlug("user bootstrap", entry.slug);
			if (userBootstrapSlugs.has(entry.slug)) {
				return yield* fail(`Duplicate user bootstrap slug: ${entry.slug}`);
			}
			userBootstrapSlugs.add(entry.slug);
			if ("entities" in entry) {
				for (const entity of entry.entities) {
					const definition = manifest.entitySchemas.find(
						({ slug }) => slug === entity.entitySchemaSlug,
					);
					if (!definition) {
						return yield* fail(
							`User bootstrap ${entry.slug} references unknown entity schema: ${entity.entitySchemaSlug}`,
						);
					}
					if (userBootstrapEntitySchemas.has(entity.entitySchemaSlug)) {
						return yield* fail(
							`User bootstrap declares entity schema more than once: ${entity.entitySchemaSlug}`,
						);
					}
					userBootstrapEntitySchemas.add(entity.entitySchemaSlug);
					const parsed = parsePropertyValuesSafe({
						properties: entity.properties,
						propertiesSchema: definition.propertiesSchema,
					});
					if (!parsed.success) {
						return yield* fail(
							`User bootstrap ${entry.slug} entity ${entity.name} has invalid properties: ${formatPropertyIssues(parsed.issues)}`,
						);
					}
				}
				continue;
			}
			yield* assertReference("User bootstrap", entry.scriptSlug, scriptSlugs);
			if (manifest.scripts.find(({ slug }) => slug === entry.scriptSlug)?.kind !== "operation") {
				return yield* fail(
					`User bootstrap ${entry.slug} script ${entry.scriptSlug} must be an operation`,
				);
			}
		}
		const membershipSlugs = new Set<string>();
		const bootstrapSchemas = new Set(
			manifest.userBootstrap.flatMap((entry) =>
				"entities" in entry ? entry.entities.map(({ entitySchemaSlug }) => entitySchemaSlug) : [],
			),
		);
		for (const membership of manifest.memberships ?? []) {
			const label = `Membership ${membership.slug}`;
			yield* assertSlug("membership", membership.slug);
			if (membershipSlugs.has(membership.slug)) {
				return yield* fail(`Duplicate membership slug: ${membership.slug}`);
			}
			membershipSlugs.add(membership.slug);
			yield* assertReference(label, membership.relationshipSchemaSlug, relationships);
			if (!bootstrapSchemas.has(membership.targetEntitySchemaSlug)) {
				return yield* fail(`${label} target must be a bootstrap-declared entity schema`);
			}
			for (const member of membership.memberEntitySchemaSlugs) {
				yield* assertReference(label, member, entities);
			}
			const members = new Set(membership.memberEntitySchemaSlugs);
			if (membership.join.entityCreate.some((slug) => !members.has(slug))) {
				return yield* fail(`${label} joins on creates of entity schemas that are not members`);
			}
			const recorded = membership.recordEventSchemaSlug;
			if (
				recorded !== undefined &&
				manifest.entitySchemas.some(
					(schema) =>
						members.has(schema.slug) && !schema.eventSchemas.some(({ slug }) => slug === recorded),
				)
			) {
				return yield* fail(`${label} record event must belong to every member schema`);
			}
		}
		for (const cron of manifest.crons) {
			yield* assertSlug("cron", cron.slug);
			if (cronSlugs.has(cron.slug)) {
				return yield* fail(`Duplicate cron slug: ${cron.slug}`);
			}
			cronSlugs.add(cron.slug);
			yield* assertReference("Cron", cron.scriptSlug, scriptSlugs);
			if ("cron" in cron.schedule && Result.isFailure(Cron.parse(cron.schedule.cron))) {
				return yield* fail(`Cron ${cron.slug} has invalid schedule: ${cron.schedule.cron}`);
			}
		}
		for (const operation of manifest.operations) {
			yield* assertSlug("operation", operation.slug);
			if (operationSlugs.has(operation.slug)) {
				return yield* fail(`Duplicate operation slug: ${operation.slug}`);
			}
			operationSlugs.add(operation.slug);
			yield* assertReference("Operation", operation.scriptSlug, scriptSlugs);
		}
		for (const workflow of manifest.workflows) {
			yield* assertSlug("workflow", workflow.slug);
			if (workflowSlugs.has(workflow.slug)) {
				return yield* fail(`Duplicate workflow slug: ${workflow.slug}`);
			}
			workflowSlugs.add(workflow.slug);
			yield* assertReference("Workflow", workflow.scriptSlug, scriptSlugs);
			if (manifest.scripts.find(({ slug }) => slug === workflow.scriptSlug)?.kind !== "workflow") {
				return yield* fail(
					`Workflow ${workflow.slug} script ${workflow.scriptSlug} must be a workflow script`,
				);
			}
		}

		for (const source of manifest.importSources) {
			yield* assertSlug("import source", source.slug);
			yield* assertReference("Import source", source.workflowSlug, workflowSlugs);
		}
		for (const provider of manifest.integrationProviders) {
			yield* assertSlug("integration provider", provider.slug);
			if (provider.lot !== "push") {
				yield* assertReference("Integration provider", provider.scriptSlug, scriptSlugs);
				if (
					manifest.scripts.find(({ slug }) => slug === provider.scriptSlug)?.kind !== "workflow"
				) {
					return yield* fail(
						`Integration provider ${provider.slug} script ${provider.scriptSlug} must be a workflow script`,
					);
				}
			}
		}

		const assertProjection = Effect.fnUntraced(function* (
			kind: string,
			projection: PluginProjection,
			sourceProperties: PluginManifestValue["relationshipSchemas"][number]["propertiesSchema"],
		) {
			const fields = Object.keys(projection.propertiesSchema.fields);
			if (
				fields.length === 0 ||
				fields.length > 20 ||
				projection.propertiesSchema.unknownKeys !== "strict" ||
				fields.some((field) => Object.hasOwn(sourceProperties.fields, field))
			) {
				return yield* fail(
					`${kind} requires a strict, non-empty output schema disjoint from source properties with at most 20 fields`,
				);
			}
			return undefined;
		});
		const ownSchemaSlugs = ownedSchemaSlugs(manifest);
		const schemaSlugsOf = (owner: DeclaredDefinitionOwner) => {
			if (owner.kind === "package") {
				return null;
			}
			return owner.kind === "kernel" ? kernelSchemaSlugs : ownSchemaSlugs;
		};
		for (const entity of manifest.entitySchemas) {
			for (const event of entity.eventSchemas) {
				if (event.projection) {
					yield* assertProjection("Event projection", event.projection, event.propertiesSchema);
				}
			}
		}
		const rollupDeclarations = new Map<string, string>();
		for (const fold of manifest.folds) {
			const { subject } = fold;
			const script = manifest.scripts.find(({ slug }) => slug === fold.scriptSlug);
			if (script?.kind !== "fold") {
				return yield* fail(`Fold ${fold.scriptSlug} must be a fold definition`);
			}
			if (
				script.capabilities.some(
					(capability) => !POLICY_SAFE_SANDBOX_CAPABILITIES.some((safe) => safe === capability),
				) ||
				script.executableDependencies.length > 0
			) {
				return yield* fail(
					`Fold ${fold.scriptSlug} must use only read-only host capabilities and cannot call other scripts`,
				);
			}
			const subjectSchemas = schemaSlugsOf(subject.owner);
			if (subjectSchemas && !subjectSchemas.entities.has(subject.entitySchemaSlug)) {
				return yield* fail(
					`Fold ${fold.scriptSlug} subject ${subject.entitySchemaSlug} is not declared`,
				);
			}
			for (const { owner, eventSchemaSlug } of fold.events) {
				if (schemaSlugsOf(owner)?.eventSlugs.has(eventSchemaSlug) === false) {
					return yield* fail(
						`Fold ${fold.scriptSlug} input schema ${eventSchemaSlug} is not declared`,
					);
				}
			}
			for (const rollup of fold.rollups ?? []) {
				const declaration = stableStringify({ rollup, scriptSlug: fold.scriptSlug });
				if ((rollupDeclarations.get(rollup.slug) ?? declaration) !== declaration) {
					return yield* fail(
						`Rollup ${rollup.slug} must be declared identically, with the same script, by every fold that declares it`,
					);
				}
				rollupDeclarations.set(rollup.slug, declaration);
			}
			for (const read of fold.entityProperties) {
				const properties = schemaSlugsOf(read.owner)?.properties;
				const missing = read.properties.find(
					(property) =>
						properties?.has(identityTupleKey(read.entitySchemaSlug, property)) === false,
				);
				if (missing !== undefined) {
					return yield* fail(
						`Fold ${fold.scriptSlug} reads ${read.entitySchemaSlug} property ${missing}, which is not declared`,
					);
				}
			}
		}
		for (const relationship of manifest.relationshipSchemas) {
			if (relationship.projection) {
				yield* assertProjection(
					"Relationship projection",
					relationship.projection,
					relationship.propertiesSchema,
				);
				const { keys, propertiesSchema } = relationship.projection;
				const field = (name: string) =>
					Object.hasOwn(propertiesSchema.fields, name) ? propertiesSchema.fields[name] : undefined;
				const filter = keys === undefined ? undefined : field(keys.filter);
				const boundedFilter =
					filter?.type === "enum"
						? filter.choices.kind === "static" &&
							filter.choices.values.every(
								({ value }) => value.length <= PROJECTION_FILTER_KEY_MAX_LENGTH,
							)
						: filter?.type === "string" &&
							(filter.validation?.maxLength ?? Number.POSITIVE_INFINITY) <=
								PROJECTION_FILTER_KEY_MAX_LENGTH;
				if (
					keys !== undefined &&
					(keys.filter === keys.sort || !boundedFilter || field(keys.sort)?.type !== "datetime")
				) {
					return yield* fail(
						`Relationship projection keys of ${relationship.slug} must name a filter field that is a static enum or a string with a maxLength of at most ${PROJECTION_FILTER_KEY_MAX_LENGTH}, and a different datetime sort field`,
					);
				}
			}
		}
		for (const hook of manifest.hooks) {
			yield* assertSlug("automation hook", hook.slug);
			yield* assertReference("Automation hook", hook.scriptSlug, scriptSlugs);
			yield* assertAutomationScript("Automation hook", hook.scriptSlug, manifest.scripts);
			for (const target of hook.targets) {
				const owned = schemaSlugsOf(target.owner);
				if (owned === null) {
					continue;
				}
				if (target.resource === "entity" || target.resource === "provider-entity-import") {
					yield* assertReference("Automation hook", target.entitySchemaSlug, owned.entities);
				}
				if (target.resource === "event") {
					yield* assertReference(
						"Automation hook",
						identityTupleKey(target.entitySchemaSlug, target.eventSchemaSlug),
						owned.events,
					);
				}
				if (target.resource === "relationship") {
					yield* assertReference(
						"Automation hook",
						target.relationshipSchemaSlug,
						owned.relationships,
					);
				}
				if (target.resource === "signal") {
					yield* assertReference("Automation hook", target.signalSchemaSlug, signals);
				}
			}
		}
		return yield* Effect.void;
	});

export const validateIntegrationProviderSettingsSchemas = (manifest: PluginManifestValue) =>
	Effect.forEach(
		manifest.integrationProviders,
		(provider) => {
			const reservedField = Object.keys(provider.settingsSchema.fields).find((field) =>
				integrationCommonPropertyNames.has(field),
			);
			if (reservedField) {
				return Effect.fail(
					fail(
						`Integration provider ${provider.slug} in plugin ${manifest.metadata.packageId} declares reserved settings field: ${reservedField}`,
					),
				);
			}
			return parsePropertySchemaInput(provider.settingsSchema).pipe(
				Effect.mapError((error) =>
					fail(
						`Integration provider ${provider.slug} in plugin ${manifest.metadata.packageId} has an invalid settingsSchema: ${formatPropertyIssues(error.issues)}`,
					),
				),
			);
		},
		{ discard: true },
	);

export const validateImportSourceInputSchemas = (manifest: PluginManifestValue) =>
	Effect.forEach(
		manifest.importSources,
		(source) => {
			const reservedField = Object.keys(source.inputSchema.fields).find(
				(field) => field === "source" || importInternalPropertyNames.has(field),
			);
			if (reservedField) {
				return Effect.fail(
					fail(
						`Import source ${source.slug} in plugin ${manifest.metadata.packageId} declares reserved input field: ${reservedField}`,
					),
				);
			}
			const invalidUploadTokenField = Object.entries(source.inputSchema.fields).find(
				([field, property]) =>
					isImportUploadTokenField(field) &&
					(property.type !== "string" || property.format?.kind !== "upload"),
			)?.[0];
			if (invalidUploadTokenField) {
				return Effect.fail(
					fail(
						`Import source ${source.slug} in plugin ${manifest.metadata.packageId} declares upload token field without upload format: ${invalidUploadTokenField}`,
					),
				);
			}
			const issues = validatePropertySchemaDefinition(source.inputSchema, { allowUpload: true });
			return issues.length === 0
				? Effect.void
				: Effect.fail(
						fail(
							`Import source ${source.slug} in plugin ${manifest.metadata.packageId} has an invalid inputSchema: ${formatPropertyIssues(issues)}`,
						),
					);
		},
		{ discard: true },
	);

export const validatePluginExecutableScripts = (plugin: {
	readonly manifest: PluginManifestValue;
	readonly scripts: ReadonlyArray<{
		readonly slug: string;
		readonly metadata: { readonly kind?: PluginScript["kind"] };
	}>;
}) =>
	Effect.gen(function* () {
		for (const entry of plugin.manifest.userBootstrap) {
			if (!("scriptSlug" in entry)) {
				continue;
			}
			const script = plugin.scripts.find(({ slug }) => slug === entry.scriptSlug);
			if (!script) {
				return yield* fail(
					`User bootstrap ${entry.slug} references missing compiled script: ${entry.scriptSlug}`,
				);
			}
			if (script.metadata.kind !== "operation") {
				return yield* fail(
					`User bootstrap ${entry.slug} script ${entry.scriptSlug} must be an operation`,
				);
			}
		}
		for (const operation of plugin.manifest.operations) {
			const script = plugin.scripts.find(({ slug }) => slug === operation.scriptSlug);
			if (!script) {
				return yield* fail(
					`Operation ${operation.slug} references missing compiled script: ${operation.scriptSlug}`,
				);
			}
			if (script.metadata.kind !== "operation") {
				return yield* fail(
					`Operation ${operation.slug} script ${operation.scriptSlug} must be an operation script`,
				);
			}
		}
		for (const workflow of plugin.manifest.workflows) {
			const script = plugin.scripts.find(({ slug }) => slug === workflow.scriptSlug);
			if (!script) {
				return yield* fail(
					`Workflow ${workflow.slug} references missing compiled script: ${workflow.scriptSlug}`,
				);
			}
			if (script.metadata.kind !== "workflow") {
				return yield* fail(
					`Workflow ${workflow.slug} script ${workflow.scriptSlug} must be a workflow script`,
				);
			}
		}
		for (const provider of plugin.manifest.integrationProviders) {
			if (provider.lot === "push") {
				continue;
			}
			const script = plugin.scripts.find(({ slug }) => slug === provider.scriptSlug);
			if (!script) {
				return yield* fail(
					`Integration provider ${provider.slug} references missing compiled script: ${provider.scriptSlug}`,
				);
			}
			if (script.metadata.kind !== "workflow") {
				return yield* fail(
					`Integration provider ${provider.slug} script ${provider.scriptSlug} must be a workflow script`,
				);
			}
		}
		return yield* Effect.void;
	});

type ScriptDescriptor = Pick<PluginScript, "kind" | "slug">;

export const validateSignalSchemaFormatterReferences = (
	kernelSignalSchemas: ReadonlyArray<SignalSchemaDefinition>,
	kernelScripts: ReadonlyArray<ScriptDescriptor>,
	kernelSignalSlugs: ReadonlySet<string>,
) =>
	Effect.gen(function* () {
		const kernelScriptSlugs = new Set(kernelScripts.map(({ slug }) => slug));
		const scriptSlugs = new Set<string>();
		for (const script of kernelScripts) {
			if (scriptSlugs.has(script.slug)) {
				return yield* fail(`Duplicate script slug: ${script.slug}`);
			}
			scriptSlugs.add(script.slug);
		}
		for (const signalSchema of kernelSignalSchemas) {
			if (
				kernelScriptSlugs.has(signalSchema.notificationHookSlug) &&
				!kernelSignalSlugs.has(signalSchema.slug)
			) {
				return yield* fail(
					`Signal schema ${signalSchema.slug} cannot reference kernel source-zero formatter: ${signalSchema.notificationHookSlug}`,
				);
			}
			const matches = kernelScripts.filter(
				({ slug }) => slug === signalSchema.notificationHookSlug,
			);
			if (matches.length === 0) {
				return yield* fail(
					`Signal schema ${signalSchema.slug} notification hook references missing script: ${signalSchema.notificationHookSlug}`,
				);
			}
			if (!matches.some(({ kind }) => kind === "automation")) {
				return yield* fail(
					`Signal schema ${signalSchema.slug} notification hook ${signalSchema.notificationHookSlug} must reference an automation script`,
				);
			}
		}
		return yield* Effect.void;
	});
