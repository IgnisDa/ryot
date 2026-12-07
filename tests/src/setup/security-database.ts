import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

const sqlString = (value: string) => `'${value.replaceAll("'", "''")}'`;

function runTestDatabaseSql(sql: string, extraArgs: string[] = []) {
	const containerId = process.env.TEST_DATABASE_CONTAINER_ID;
	if (!containerId) {
		throw new Error("TEST_DATABASE_CONTAINER_ID is not set");
	}
	return execFileSync(
		"docker",
		[
			"exec",
			containerId,
			"psql",
			"-U",
			"test-user",
			"-d",
			"test-db",
			"-v",
			"ON_ERROR_STOP=1",
			...extraArgs,
			"-c",
			sql,
		],
		{ encoding: "utf8" },
	);
}

export function executeTestDatabaseSql(sql: string) {
	return runTestDatabaseSql(sql);
}

export function queryTestDatabaseJson<T>(sql: string) {
	return JSON.parse(runTestDatabaseSql(sql, ["-t", "-A"]).trim()) as T;
}

function updateCacheRow(key: Record<string, string>, update: string) {
	const output = executeTestDatabaseSql(
		`UPDATE application_cache SET ${update} WHERE key = ${sqlString(JSON.stringify(key))}`,
	);
	if (!/\bUPDATE 1\s*$/.test(output)) {
		throw new Error(
			"Expected to update exactly one matching application cache row",
		);
	}
}

export function agePasswordChangeSession(token: string) {
	updateCacheRow(
		{ UserPasswordChangeSession: token },
		"created_at = now() - interval '31 minutes', expires_at = now() + interval '1 hour'",
	);
}

export function expirePasswordChangeSession(token: string) {
	updateCacheRow(
		{ UserPasswordChangeSession: token },
		"expires_at = now() - interval '1 minute'",
	);
}

export function expireOidcAuthorizationSession(state: string) {
	updateCacheRow(
		{ OidcAuthorizationSession: state },
		"expires_at = now() - interval '1 minute'",
	);
}

export function createTestAccessLink(userId: string, isAccountDefault = false) {
	const id = `acl_${randomUUID()}`;
	executeTestDatabaseSql(
		`INSERT INTO access_link (id, user_id, name, is_account_default, is_mutation_allowed) VALUES (${sqlString(id)}, ${sqlString(userId)}, 'Security regression access link', ${isAccountDefault}, true)`,
	);
	return id;
}
