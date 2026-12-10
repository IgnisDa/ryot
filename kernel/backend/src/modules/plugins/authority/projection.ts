import type { PluginAuthorityChange } from "@ryot-io/contract/modules/plugins/authority";
import { httpRequestOrigin } from "@ryot-io/contract/modules/plugins/http-origins";
import {
	type PluginManifest,
	pluginNetworkAccess,
	type PluginOperationAuth,
} from "@ryot-io/contract/modules/plugins/manifest";
import type { ManifestText } from "@ryot-io/contract/modules/plugins/manifest-text";
import type { SandboxHostCapability } from "@ryot-io/contract/modules/scripts/wire";
import type { PluginClientImport } from "@ryot-io/plugin-client-contract";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";

/** One element of an authority set: growth is a candidate key missing from the base. */
export type PluginAuthorityItem = { readonly key: string; readonly change: PluginAuthorityChange };

/** A revision's authority: canonical, sorted sets compared dimension by dimension. */
export type PluginAuthority = {
	readonly origins: ReadonlyArray<string>;
	readonly reach: ReadonlyArray<PluginAuthorityItem>;
	readonly schedules: ReadonlyArray<PluginAuthorityItem>;
	readonly reactions: ReadonlyArray<PluginAuthorityItem>;
	readonly dataShape: ReadonlyArray<PluginAuthorityItem>;
	readonly ingestion: ReadonlyArray<PluginAuthorityItem>;
	readonly memberships: ReadonlyArray<PluginAuthorityItem>;
	readonly capabilities: ReadonlyArray<PluginAuthorityItem>;
	readonly enteredServers: ReadonlyArray<PluginAuthorityItem>;
	readonly oauthProviders: ReadonlyArray<PluginOAuthAuthority>;
	readonly operations: ReadonlyArray<PluginOperationAuthority>;
};

type ScriptAuthority = {
	readonly metadata: { readonly capabilities: ReadonlyArray<SandboxHostCapability> };
};

type PluginOperationAuthority = {
	readonly slug: string;
	readonly title: string;
	readonly readOnly: boolean;
	readonly auth: PluginOperationAuth;
};

type PluginOAuthAuthority = {
	readonly slug: string;
	readonly name: ManifestText;
	readonly sites: ReadonlyArray<string>;
	readonly scopes: ReadonlyArray<string>;
};

const membershipJoins = [
	["events", "events"],
	["provider-import", "providerImport"],
	["collection-add", "kernelCollectionAdd"],
] as const;

const sortedUnique = (values: Iterable<string>) => [...new Set(values)].sort(compareCodeUnits);

const item = (key: ReadonlyArray<string>, change: PluginAuthorityChange): PluginAuthorityItem => ({
	change,
	key: stableStringify(key),
});

const canonicalItems = (items: ReadonlyArray<PluginAuthorityItem>) =>
	[...new Map(items.map((entry) => [entry.key, entry])).values()].sort((left, right) =>
		compareCodeUnits(left.key, right.key),
	);

const bySlug = <A extends { readonly slug: string }>(values: ReadonlyArray<A>) =>
	[...values].sort((left, right) => compareCodeUnits(left.slug, right.slug));

export const pluginAuthority = (
	manifest: PluginManifest,
	scripts: ReadonlyArray<ScriptAuthority>,
	clientImports: ReadonlyArray<PluginClientImport>,
): PluginAuthority => {
	const fallback = manifest.metadata.name;
	const named = (names: ReadonlyMap<string, ManifestText>, key: string) =>
		names.get(key) ?? fallback;
	const entities = new Map(manifest.entitySchemas.map(({ slug, name }) => [slug, name]));
	const events = new Map(
		manifest.entitySchemas.flatMap((entity) =>
			entity.eventSchemas.map(({ slug, name }) => [stableStringify([entity.slug, slug]), name]),
		),
	);
	const eventsBySlug = new Map(
		manifest.entitySchemas.flatMap(({ eventSchemas }) =>
			eventSchemas.map(({ slug, name }) => [slug, name]),
		),
	);
	const relationships = new Map(manifest.relationshipSchemas.map(({ slug, name }) => [slug, name]));
	const signals = new Map(manifest.signalSchemas.map(({ slug, name }) => [slug, name]));
	const importSources = new Map(manifest.importSources.map(({ slug, name }) => [slug, name]));
	const integrations = new Map(manifest.integrationProviders.map(({ slug, name }) => [slug, name]));
	const { origins, serverUrlFields } = pluginNetworkAccess(manifest);

	return {
		origins: sortedUnique(origins),
		operations: bySlug(
			manifest.operations.map(({ slug, auth, title, hints }) => ({
				slug,
				auth,
				title,
				readOnly: hints.readOnly,
			})),
		),
		capabilities: canonicalItems(
			scripts.flatMap(({ metadata }) =>
				metadata.capabilities.map((capability) =>
					item([capability], { capability, kind: "capability" }),
				),
			),
		),
		oauthProviders: bySlug(
			(manifest.oauthProviders ?? []).map(({ slug, name, scopes, tokenUrl, authorizeUrl }) => ({
				slug,
				name,
				scopes: sortedUnique(scopes),
				sites: sortedUnique(
					[authorizeUrl, tokenUrl].flatMap((url) => httpRequestOrigin(url) ?? []),
				),
			})),
		),
		reach: canonicalItems([
			...Object.values(manifest.dependencies ?? {}).map((reference) =>
				item(["dependency", reference.scope, reference.packageId], {
					reference,
					kind: "plugin-dependency",
				}),
			),
			...clientImports.map(({ reference, exportName }) =>
				item(["export", reference.scope, reference.packageId, exportName], {
					reference,
					kind: "plugin-export",
				}),
			),
		]),
		schedules: canonicalItems([
			...manifest.crons.map(({ schedule, description }) =>
				"cron" in schedule
					? item(["cron", schedule.cron], { description, kind: "schedule" })
					: item(["tier", schedule.tier], { kind: "infrequent-schedule" }),
			),
			...(manifest.signalSchedules ?? []).map(({ slug, signal }) =>
				item(["signal-schedule", slug], {
					kind: "signal-schedule",
					signal: named(signals, signal),
				}),
			),
		]),
		ingestion: canonicalItems([
			...manifest.providers.map(({ slug, name }) =>
				item(["provider", slug], { name, kind: "provider" }),
			),
			...manifest.importSources.map(({ slug, name }) =>
				item(["import-source", slug], { name, kind: "import-source" }),
			),
			...manifest.integrationProviders.map(({ lot, slug, name }) =>
				item(["integration", slug, lot], { lot, name, kind: "integration" }),
			),
			...manifest.userBootstrap.map(({ slug, description }) =>
				item(["bootstrap", slug], { description, kind: "bootstrap" }),
			),
		]),
		dataShape: canonicalItems([
			...manifest.entitySchemas.flatMap((entity) => [
				item(["entity", entity.slug], { name: entity.name, kind: "entity-type" }),
				...entity.eventSchemas.map(({ slug, name }) =>
					item(["event", entity.slug, slug], { name, kind: "event-type", entity: entity.name }),
				),
			]),
			...manifest.relationshipSchemas.map(({ slug, name }) =>
				item(["relationship", slug], { name, kind: "relationship-type" }),
			),
			...manifest.signalSchemas.map(({ slug, name }) =>
				item(["signal", slug], { name, kind: "signal-type" }),
			),
		]),
		memberships: canonicalItems(
			(manifest.memberships ?? []).flatMap(({ slug, join, targetEntitySchemaSlug }) => {
				const target = named(entities, targetEntitySchemaSlug);
				const joins = membershipJoins.flatMap(([flag, field]) =>
					join[field]
						? [
								item([slug, targetEntitySchemaSlug, flag], {
									target,
									join: flag,
									kind: "membership-join",
								}),
							]
						: [],
				);
				return joins.concat(
					join.entityCreate.map((entity) =>
						item([slug, targetEntitySchemaSlug, "entity-create", entity], {
							target,
							kind: "membership-create",
							entity: named(entities, entity),
						}),
					),
				);
			}),
		),
		enteredServers: canonicalItems([
			...serverUrlFields.config.map((field) =>
				item(["config", field], { kind: "entered-server", source: { kind: "config" } }),
			),
			...Object.entries(serverUrlFields.importSources).flatMap(([slug, fields]) =>
				fields.map((field) =>
					item(["import-source", slug, field], {
						kind: "entered-server",
						source: { kind: "import-source", name: named(importSources, slug) },
					}),
				),
			),
			...Object.entries(serverUrlFields.integrationProviders).flatMap(([slug, fields]) =>
				fields.map((field) =>
					item(["integration", slug, field], {
						kind: "entered-server",
						source: { kind: "integration", name: named(integrations, slug) },
					}),
				),
			),
		]),
		reactions: canonicalItems([
			...manifest.hooks.flatMap(({ stage, targets }) =>
				targets.map((target) => {
					if ("owner" in target) {
						return item([stage, "collection-event", target.operation, target.eventSchemaSlug], {
							stage,
							kind: "reaction",
							target: {
								operation: target.operation,
								resource: "collection-event",
								event: target.eventSchemaSlug,
							},
						});
					}
					if (target.resource === "event") {
						return item(
							[stage, "event", target.operation, target.entitySchemaSlug, target.eventSchemaSlug],
							{
								stage,
								kind: "reaction",
								target: {
									resource: "event",
									operation: target.operation,
									entity: named(entities, target.entitySchemaSlug),
									event: named(
										events,
										stableStringify([target.entitySchemaSlug, target.eventSchemaSlug]),
									),
								},
							},
						);
					}
					if (target.resource === "entity") {
						return item([stage, "entity", target.operation, target.entitySchemaSlug], {
							stage,
							kind: "reaction",
							target: {
								resource: "entity",
								operation: target.operation,
								entity: named(entities, target.entitySchemaSlug),
							},
						});
					}
					if (target.resource === "signal") {
						return item([stage, "signal", target.signalSchemaSlug], {
							stage,
							kind: "reaction",
							target: { resource: "signal", signal: named(signals, target.signalSchemaSlug) },
						});
					}
					if (target.resource === "relationship") {
						return item([stage, "relationship", target.operation, target.relationshipSchemaSlug], {
							stage,
							kind: "reaction",
							target: {
								resource: "relationship",
								operation: target.operation,
								relationship: named(relationships, target.relationshipSchemaSlug),
							},
						});
					}
					return item([stage, "provider-entity-import", target.entitySchemaSlug], {
						stage,
						kind: "reaction",
						target: {
							resource: "provider-entity-import",
							entity: named(entities, target.entitySchemaSlug),
						},
					});
				}),
			),
			...manifest.entitySchemas.flatMap(({ slug, name, fold }) =>
				(fold?.eventSchemaSlugs ?? []).map((event) =>
					item(["fold", slug, event], {
						subject: name,
						kind: "fold-input",
						event: named(eventsBySlug, event),
					}),
				),
			),
		]),
	};
};
