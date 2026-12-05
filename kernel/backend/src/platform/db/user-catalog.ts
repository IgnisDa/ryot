import {
	dataJsonImportInputSchema,
	dataJsonIntegrationSettingsSchema,
} from "@ryot-app/contract/modules/imports/data-json";
import type { Message } from "@ryot-app/i18n/message";
import { kernelMessage } from "@ryot-app/kernel-messages/message";
import { sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";

import { builtinSavedViewIdSql } from "#schema/tables/views";

import {
	dropStatementTriggers,
	type StatementTriggers,
	statementTriggers,
} from "./statement-triggers";

const userPluginColumns = [
	"user_id",
	"plugin_id",
	"installation_id",
	"is_hidden",
	"is_listed",
	"scope",
	"sort_order",
	"is_executable",
	"owner_user_id",
	"health",
	"package_id",
	"active_revision_id",
	"config_revision_id",
	"is_definition_effective",
];

const columns = userPluginColumns.join(", ");

const refreshInstallations = (scope: (alias: string) => string) => `
	delete from user_plugin s
	where ${scope("s")}
		and not exists (select from user_plugin_resolved r where r.installation_id = s.installation_id);
	insert into user_plugin (${columns})
	select ${columns} from user_plugin_resolved r
	where ${scope("r")}
	on conflict (installation_id) do update
	set (${columns}) = (${userPluginColumns.map((column) => `excluded.${column}`).join(", ")})
	where user_plugin is distinct from excluded;`;

const changed = (tracked: ReadonlyArray<string>) =>
	`select n.id from new_rows n join old_rows o on o.id = n.id
	where (${tracked.map((column) => `n.${column}`).join(", ")}) is distinct from (${tracked.map((column) => `o.${column}`).join(", ")})`;

const refresh = (installations: string) =>
	`perform ryot_refresh_user_plugin(array(${installations}))`;

const jsonb = (value: unknown) => `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`;

const kernelOwner =
	"u.id as user_id, null::text as plugin_id, null::text as package_id, null::text as plugin_scope, true as is_effective";

const pluginOwner =
	"p.user_id, p.plugin_id, p.package_id, p.scope as plugin_scope, p.is_definition_effective as is_effective";

/** Kernel rows apply to every user; a plugin's rows to the users who list it, from its active revision. */
const definitions = (view: {
	readonly from: string;
	readonly where?: string;
	readonly columns?: string;
	readonly revision?: string;
}) => {
	const revision = view.revision ?? "d.plugin_revision_id";
	const extra = view.columns ?? "";
	return `select d.*, ${kernelOwner}${extra} from ${view.from} cross join "user" u where ${revision} is null
	union all
	select d.*, ${pluginOwner}${extra} from ${view.from}
	join user_plugin p on p.active_revision_id = ${revision} and p.is_listed${view.where ? ` where ${view.where}` : ""}`;
};

const declaresEntities = (relationship: string) =>
	["source", "target"]
		.map(
			(
				side,
			) => `(${relationship}.${side}_entity_schema_slug is null or exists (select from definition_entity_schema declared
		where declared.plugin_revision_id = ${relationship}.plugin_revision_id and declared.slug = ${relationship}.${side}_entity_schema_slug))`,
		)
		.join(" and ");

const builtinSavedViewId = (userId: string, pluginId: string) =>
	new PgDialect().sqlToQuery(
		builtinSavedViewIdSql(sql.raw(userId), sql.raw(pluginId), sql.raw("d.slug")),
	).sql;

const builtinSavedViews = (arm: {
	readonly from: string;
	readonly where: string;
	readonly userId: string;
	readonly pluginId: string;
	readonly packageId: string;
	readonly installationId: string;
	readonly overridePluginId: string;
}) => `select ${builtinSavedViewId(arm.userId, arm.pluginId)} as id, ${arm.pluginId} as plugin_id,
		${arm.packageId} as package_id, ${arm.userId} as user_id, d.slug, d.name, d.icon,
		${arm.installationId} as plugin_installation_id,
		(('x' || left(md5(d.id), 8))::bit(32)::integer & 1073741823) + coalesce(o.revision, 0) as revision,
		coalesce(o.sort_order, d.sort_order) as sort_order, d.sort_order as default_sort_order, d.data_sources,
		true as is_builtin, coalesce(o.is_hidden, false) as is_hidden, d.renderer, null::timestamptz as created_at,
		d.settings, null::timestamptz as updated_at, d.arguments, d.filter, d.sort
	from ${arm.from}
	left join saved_view_override o on o.user_id = ${arm.userId} and o.slug = d.slug and ${arm.overridePluginId}
	where ${arm.where}`;

const executableColumns =
	"d.id, d.slug, p.user_id, d.name, d.position, p.plugin_id, d.description, p.installation_id, p.package_id, p.scope as plugin_scope, p.config_revision_id, d.plugin_revision_id";

const dataJsonColumns = (name: Message, description: Message) =>
	`'kernel:data-json:' || u.id, 'data-json', u.id, ${jsonb(name)}, 0, null, ${jsonb(description)}, null, null, null, null, null`;

const executableProviders = `user_plugin p join sandbox_provider s on s.plugin_id = p.plugin_id and p.is_executable
	and exists (select from definition_provider d where d.plugin_revision_id = p.active_revision_id
		and d.slug = s.slug and d.root_entity_schema_slug = s.root_entity_schema_slug)
	and exists (select from definition_entity_schema e where e.plugin_revision_id = p.active_revision_id
		and e.slug = s.root_entity_schema_slug)`;

/** The catalog relations RyotQL reads, each with its rows for every user; none reads another. */
const catalogViews = new Map([
	["user_entity_schema", definitions({ from: "definition_entity_schema d" })],
	[
		"user_relationship_schema",
		definitions({ where: declaresEntities("d"), from: "definition_relationship_schema d" }),
	],
	[
		"user_sandbox_provider",
		`select s.*, p.user_id, p.installation_id, p.package_id, p.scope as plugin_scope
	from ${executableProviders}`,
	],
	[
		"user_event_schema",
		definitions({
			revision: "e.plugin_revision_id",
			columns: ", e.slug as entity_schema_slug, e.plugin_revision_id",
			from: "definition_event_schema d join definition_entity_schema e on e.id = d.entity_schema_id",
		}),
	],
	[
		"user_calendar_source_effective",
		`select d.*, ${pluginOwner}, coalesce(o.is_hidden, false) as is_hidden
	from user_plugin p join definition_calendar_source d on d.plugin_revision_id = p.active_revision_id
	left join calendar_source_override o on o.user_id = p.user_id and o.plugin_id = p.plugin_id and o.slug = d.slug
	where p.is_listed`,
	],
	[
		"user_signal_schema",
		definitions({
			from: "definition_signal_schema d",
			where: `d.audience_policy ->> 'kind' <> 'related_users' or exists (select from definition_relationship_schema r
				where r.plugin_revision_id = d.plugin_revision_id and r.slug = d.audience_policy ->> 'relationshipSchemaSlug'
				and ${declaresEntities("r")})`,
		}),
	],
	[
		"user_sandbox_provider_operation",
		`select p.user_id, s.plugin_id, o.operation, s.id as provider_id, p.package_id, o.options_schema
	from ${executableProviders}
	join definition_provider_operation o on o.plugin_revision_id = p.active_revision_id and o.provider_slug = s.slug
	join sandbox_script script on script.plugin_revision_id = o.plugin_revision_id and script.slug = o.script_slug
		and script.provider_id = s.id and script.metadata ->> 'kind' = 'provider'
		and script.metadata -> 'providerOperations' ? o.operation`,
	],
	[
		"user_integration_provider",
		`select ${executableColumns}, script.id as script_id, d.script_slug, d.lot, d.plan, d.entitlement, d.settings_schema
	from user_plugin p join definition_integration_provider d on d.plugin_revision_id = p.active_revision_id
	left join sandbox_script script on script.plugin_revision_id = d.plugin_revision_id and script.slug = d.script_slug
	where p.is_executable
	union all
	select ${dataJsonColumns(
		kernelMessage("definition.integration-provider.data-json.name"),
		kernelMessage("definition.integration-provider.data-json.description"),
	)}, null, null, 'sink', null, null, ${jsonb(dataJsonIntegrationSettingsSchema)}
	from "user" u`,
	],
	[
		"user_import_source",
		`select ${executableColumns}, d.workflow_slug, d.plan, script.id as workflow_script_id, d.export_help,
		d.input_schema, d.required_plugin_config_keys
	from user_plugin p join definition_import_source d on d.plugin_revision_id = p.active_revision_id
	left join sandbox_script script on script.plugin_revision_id = d.plugin_revision_id and script.slug = d.workflow_script_slug
	where p.is_executable
	union all
	select ${dataJsonColumns(
		kernelMessage("definition.import-source.data-json.name"),
		kernelMessage("definition.import-source.data-json.description"),
	)}, 'data-json', null, null, null, ${jsonb(dataJsonImportInputSchema)}, '{}'
	from "user" u`,
	],
	[
		"user_saved_view_effective",
		`select s.id, null::text as plugin_id, custom_plugin.package_id, s.user_id, s.slug, s.name, s.icon,
		s.plugin_installation_id, s.revision, s.sort_order, null::integer as default_sort_order, s.data_sources,
		false as is_builtin, s.is_hidden, s.renderer, s.created_at, s.settings, s.updated_at, s.arguments, s.filter, s.sort
	from saved_view s
	left join plugin_installation custom_installation on custom_installation.id = s.plugin_installation_id
	left join plugin custom_plugin on custom_plugin.id = custom_installation.plugin_id
	union all
	${builtinSavedViews({
		userId: "u.id",
		pluginId: "null::text",
		packageId: "null::text",
		installationId: "null::text",
		where: "d.plugin_revision_id is null",
		overridePluginId: "o.plugin_id is null",
		from: 'definition_saved_view d cross join "user" u',
	})}
	union all
	${builtinSavedViews({
		userId: "p.user_id",
		where: "p.is_listed",
		pluginId: "p.plugin_id",
		packageId: "p.package_id",
		installationId: "p.installation_id",
		overridePluginId: "o.plugin_id = p.plugin_id",
		from: "user_plugin p join definition_saved_view d on d.plugin_revision_id = p.active_revision_id",
	})}`,
	],
]);

// Triggers, because every writer of an installation, its plugin, or the configuration revisions they
// pin has to keep the stored row current: services, backup restores, and one-time migrations.
// Deletes cascade through the stored row's foreign keys.
const triggers = [
	{
		trigger: "ryot_user_plugin",
		events: ["insert", "update"],
		tables: ["plugin_installation"],
		function: "ryot_user_plugin_installation",
		body: ({ event }) =>
			refresh(
				event === "insert"
					? "select id from new_rows"
					: changed([
							"user_id",
							"plugin_id",
							"health",
							"is_hidden",
							"sort_order",
							"uninstalled_at",
							"active_config_revision_id",
						]),
			),
	},
	{
		tables: ["plugin"],
		events: ["update"],
		trigger: "ryot_user_plugin",
		function: "ryot_user_plugin_plugin",
		body: () =>
			refresh(
				`select i.id from plugin_installation i where i.plugin_id in (${changed([
					"status",
					"package_id",
					"owner_user_id",
					"active_revision_id",
					"environment_config_revision_id",
				])})`,
			),
	},
	{
		events: ["update"],
		trigger: "ryot_user_plugin",
		tables: ["plugin_config_revision"],
		function: "ryot_user_plugin_config_revision",
		body: () =>
			refresh(
				`with changed as (${changed([
					"owner_user_id",
					"plugin_revision_id",
					"plugin_installation_id",
					"encrypted_payload is null",
				])})
				select i.id from plugin_installation i where i.active_config_revision_id in (select id from changed)
				union
				select i.id from plugin_installation i join plugin p on p.id = i.plugin_id
				where p.environment_config_revision_id in (select id from changed)`,
			),
	},
] satisfies ReadonlyArray<StatementTriggers>;

const dropViews = `drop view if exists ${[...catalogViews.keys()].join(", ")}, user_plugin_resolved`;

// The views depend on columns schema migrations may change, so they and the triggers that read them
// are dropped before migrations run; the boot refresh repairs rows that migrations change meanwhile.
export const userCatalogPreMigrationStatements = [
	dropViews,
	...triggers.flatMap(dropStatementTriggers),
];

export const userCatalogStatements = [
	dropViews,
	`create view user_plugin_resolved as
	select i.user_id, i.plugin_id, i.id as installation_id, i.is_hidden,
		i.health <> 'incompatible' as is_listed,
		case when p.owner_user_id is null then 'system' else 'user' end as scope,
		i.sort_order,
		not i.is_hidden and i.health = 'ready' and case when p.owner_user_id is null
			then coalesce(environment_config.plugin_revision_id = p.active_revision_id
				and environment_config.encrypted_payload is not null and environment_config.owner_user_id is null, false)
			else coalesce(installation_config.plugin_revision_id = p.active_revision_id
				and installation_config.encrypted_payload is not null and installation_config.owner_user_id = i.user_id
				and installation_config.plugin_installation_id = i.id, false)
		end as is_executable,
		p.owner_user_id, i.health, p.package_id, p.active_revision_id,
		case when p.owner_user_id is null then p.environment_config_revision_id else i.active_config_revision_id end
			as config_revision_id,
		not i.is_hidden and (i.health = 'ready' or (p.owner_user_id is null and i.health = 'installing'))
			as is_definition_effective
	from plugin_installation i
	join plugin p on p.id = i.plugin_id
	left join plugin_config_revision installation_config on installation_config.id = i.active_config_revision_id
	left join plugin_config_revision environment_config on environment_config.id = p.environment_config_revision_id
	where i.uninstalled_at is null and p.status = 'active' and p.active_revision_id is not null
		and (p.owner_user_id is null or p.owner_user_id = i.user_id)`,
	`create or replace function ryot_refresh_user_plugin(installation_ids text[]) returns void language plpgsql set search_path from current as $$
begin
	if installation_ids is null then
		${refreshInstallations(() => "true")}
	else
		${refreshInstallations((alias) => `${alias}.installation_id = any(installation_ids)`)}
	end if;
end $$`,
	...triggers.flatMap(statementTriggers),
	// The lock keeps writers out until commit, when the triggers above take effect, so none can
	// change an input after this refresh read it.
	`do $$ begin
	lock table plugin_installation, plugin, plugin_config_revision in share row exclusive mode;
	perform ryot_refresh_user_plugin(null);
end $$`,
	"analyze user_plugin",
	...[...catalogViews].map(([name, query]) => `create view ${name} as ${query}`),
];
