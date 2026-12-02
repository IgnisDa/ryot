import { expect } from "bun:test";

import { arrayContaining } from "@ryot-app/testing/matchers";
import { it } from "@voila.dev/effect-bun-test";
import { getTableConfig, PgDialect } from "drizzle-orm/pg-core";

import {
	automationTrigger,
	automationTriggerRecipient,
	notificationSubscription,
} from "#schema/tables/automations";

const dialect = new PgDialect();

it("defines generated, user-owned notification subscription", () => {
	const config = getTableConfig(notificationSubscription);
	const id = config.columns.find((column) => column.name === "id");
	const userId = config.columns.find((column) => column.name === "user_id");
	expect(id).toMatchObject({ notNull: true, primary: true });
	expect(id?.defaultFn).toBeTypeOf("function");
	expect(userId?.notNull).toBe(true);
	expect(config.foreignKeys.some(({ onDelete }) => onDelete === "cascade")).toBe(true);
	expect(config.foreignKeys.some(({ onDelete }) => onDelete === "restrict")).toBe(true);
});

it("uniquely identifies notification subscription by user and signal schema", () => {
	const config = getTableConfig(notificationSubscription);
	expect(config.uniqueConstraints).toHaveLength(1);
	expect(config.uniqueConstraints[0]?.getName()).toBe(
		"notification_subscription_user_signal_unique",
	);
	expect(config.uniqueConstraints[0]?.columns.map((column) => column.name)).toEqual([
		"user_id",
		"signal_schema_slug",
		"signal_schema_plugin_id",
	]);
	expect(config.uniqueConstraints[0]?.nullsNotDistinct).toBe(true);
});

it("defines automation trigger columns and indexes", () => {
	const config = getTableConfig(automationTrigger);
	const columns = config.columns.map(({ name, notNull }) => [name, notNull]);
	const expectedColumns = [
		["initiator_id", false],
		["parent_run_id", false],
		["import_run_id", false],
		["integration_id", false],
		["parent_trigger_id", false],
		["id", true],
		["depth", true],
		["provider_execution_id", false],
		["execution_id", true],
		["root_execution_id", true],
		["payload", false],
		["payload_pruned_at", false],
		["blocked_reason", false],
		["occurred_at", true],
		["lane", true],
		["scope_user_id", false],
		["category", true],
		["source", true],
		["operation", true],
		["resource_kind", true],
		["created_at", true],
		["initiator_kind", true],
	];
	expect(columns).toHaveLength(expectedColumns.length);
	expect(columns).toEqual<unknown>(arrayContaining(expectedColumns));
	expect(config.indexes.map((entry) => entry.config.name)).toEqual([
		"automation_trigger_root_idx",
		"automation_trigger_parent_run_idx",
		"automation_trigger_parent_trigger_idx",
		"automation_trigger_scope_idx",
		"automation_trigger_retention_idx",
	]);
});

it("constrains automation trigger kind and causation", () => {
	const config = getTableConfig(automationTrigger);
	const checks = new Map(
		config.checks.map((entry) => [entry.name, dialect.sqlToQuery(entry.value).sql]),
	);
	expect(checks.get("automation_trigger_kind_check")).toContain("provider-entity-import");
	expect(checks.get("automation_trigger_causation_check")).toContain("parent_run_id");
	expect(checks.get("automation_trigger_causation_check")).toContain("parent_trigger_id");
	expect(checks.get("automation_trigger_payload_check")).toContain("payload_pruned_at");
});

it("keeps trigger scope when its user is deleted", () => {
	const config = getTableConfig(automationTrigger);
	const userForeignKey = config.foreignKeys.find(
		(entry) => entry.reference().columns[0]?.name === "scope_user_id",
	);
	expect(userForeignKey?.reference().columns.map((column) => column.name)).toEqual([
		"scope_user_id",
	]);
	expect(userForeignKey?.reference().foreignColumns.map((column) => column.name)).toEqual(["id"]);
	expect(userForeignKey?.onDelete).toBe("set null");
});

it("defines trigger recipients with a user-trigger key", () => {
	const config = getTableConfig(automationTriggerRecipient);
	expect(config.columns.map(({ name, notNull }) => [name, notNull])).toEqual([
		["user_id", true],
		["trigger_id", true],
	]);
	expect(config.indexes.map((entry) => entry.config.name)).toEqual([
		"automation_trigger_recipient_user_idx",
	]);
	expect(config.primaryKeys[0]?.columns.map((column) => column.name)).toEqual([
		"trigger_id",
		"user_id",
	]);
	expect(config.foreignKeys.map((entry) => entry.onDelete)).toEqual(["cascade", "cascade"]);
});
