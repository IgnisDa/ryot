import { statementTriggers } from "./statement-triggers";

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

// Triggers, because every writer of an installation, its plugin, or the configuration revisions they
// pin has to keep the stored row current: services, backup restores, and one-time migrations.
// Deletes cascade through the stored row's foreign keys.
export const userCatalogStatements = [
	"drop view if exists user_plugin_resolved",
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
	...statementTriggers({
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
	}),
	...statementTriggers({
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
	}),
	...statementTriggers({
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
	}),
	// The lock keeps writers out until commit, when the triggers above take effect, so none can
	// change an input after this refresh read it.
	`do $$ begin
	lock table plugin_installation, plugin, plugin_config_revision in share row exclusive mode;
	perform ryot_refresh_user_plugin(null);
end $$`,
	"analyze user_plugin",
];
