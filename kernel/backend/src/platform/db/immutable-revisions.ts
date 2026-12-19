import { type SQL, sql } from "drizzle-orm";

export const pluginRevisionSections = (manifest: SQL) => ({
	manifest: sql`${manifest}`.as("manifest"),
	hooks: sql`${manifest} -> 'hooks'`.as("hooks"),
	folds: sql`${manifest} -> 'folds'`.as("folds"),
	crons: sql`${manifest} -> 'crons'`.as("crons"),
	client: sql`${manifest} -> 'client'`.as("client"),
	queries: sql`${manifest} -> 'queries'`.as("queries"),
	scripts: sql`${manifest} -> 'scripts'`.as("scripts"),
	name: sql`${manifest} -> 'metadata' -> 'name'`.as("name"),
	workflows: sql`${manifest} -> 'workflows'`.as("workflows"),
	providers: sql`${manifest} -> 'providers'`.as("providers"),
	icon: sql`${manifest} -> 'metadata' ->> 'icon'`.as("icon"),
	operations: sql`${manifest} -> 'operations'`.as("operations"),
	memberships: sql`${manifest} -> 'memberships'`.as("memberships"),
	dependencies: sql`${manifest} -> 'dependencies'`.as("dependencies"),
	version: sql`${manifest} -> 'metadata' ->> 'version'`.as("version"),
	configSchema: sql`${manifest} -> 'configSchema'`.as("config_schema"),
	signalSchemas: sql`${manifest} -> 'signalSchemas'`.as("signal_schemas"),
	entitySchemas: sql`${manifest} -> 'entitySchemas'`.as("entity_schemas"),
	userBootstrap: sql`${manifest} -> 'userBootstrap'`.as("user_bootstrap"),
	startingPoints: sql`${manifest} -> 'startingPoints'`.as("starting_points"),
	oauthProviders: sql`${manifest} -> 'oauthProviders'`.as("oauth_providers"),
	packageId: sql`${manifest} -> 'metadata' ->> 'packageId'`.as("package_id"),
	httpRateLimits: sql`${manifest} -> 'httpRateLimits'`.as("http_rate_limits"),
	description: sql`${manifest} -> 'metadata' -> 'description'`.as("description"),
	agentInstructions: sql`${manifest} ->> 'agentInstructions'`.as("agent_instructions"),
	userSettingsSchema: sql`${manifest} -> 'userSettingsSchema'`.as("user_settings_schema"),
	relationshipSchemas: sql`${manifest} -> 'relationshipSchemas'`.as("relationship_schemas"),
	integrationProviders: sql`${manifest} -> 'integrationProviders'`.as("integration_providers"),
});

// TODO: Drizzle cannot generate triggers (https://github.com/drizzle-team/drizzle-orm/issues/843), so startup installs these after migrations.
// The only update allowed records a revision's first activation.
export const immutableRevisionStatements = [
	`create or replace function ryot_reject_revision_update() returns trigger language plpgsql set search_path from current as $$
begin
	if old.activated_at is null and new.activated_at is not null and to_jsonb(new) - 'activated_at' = to_jsonb(old) - 'activated_at' then
		return new;
	end if;
	raise exception using errcode = 'P0001', message = 'plugin revisions are immutable';
end $$`,
	`create or replace trigger ryot_plugin_revision_immutable before update on plugin_revision for each row execute function ryot_reject_revision_update()`,
];
