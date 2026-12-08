import type { PluginPackageId } from "@ryot-io/contract/schema/brands";
import type { PluginClientImport } from "@ryot-io/plugin-client-contract";
import { sql } from "drizzle-orm";
import {
	bytea,
	check,
	jsonb,
	primaryKey,
	smallint,
	snakeCase,
	text,
	unique,
} from "drizzle-orm/pg-core";

export const clientArtifact = snakeCase.table(
	"client_artifact",
	{
		format: smallint(),
		apiVersion: smallint(),
		bridgeVersion: smallint(),
		pageDeclarationHash: text(),
		compilerVersion: smallint(),
		clientDeclarationHash: text(),
		hash: text().notNull().primaryKey(),
		packageId: text().$type<PluginPackageId>(),
		imports: jsonb().$type<readonly PluginClientImport[]>().notNull().default([]),
	},
	(table) => [
		unique("client_artifact_hash_package_unique").on(table.hash, table.packageId),
		check(
			"client_artifact_package_declaration_check",
			sql`(${table.packageId} is null) = (${table.clientDeclarationHash} is null)`,
		),
		check(
			"client_artifact_server_versions_check",
			sql`num_nonnulls(${table.format}, ${table.apiVersion}, ${table.bridgeVersion}, ${table.compilerVersion}) = case when ${table.packageId} is null then 4 else 0 end`,
		),
	],
);

export const clientArtifactFile = snakeCase.table(
	"client_artifact_file",
	{
		name: text().notNull(),
		contents: bytea().notNull(),
		contentType: text().notNull(),
		staticImports: jsonb().$type<readonly string[]>().notNull().default([]),
		artifactHash: text()
			.notNull()
			.references(() => clientArtifact.hash),
	},
	(table) => [primaryKey({ columns: [table.artifactHash, table.name] })],
);
