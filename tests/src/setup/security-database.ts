import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { vi } from "vitest";

const sqlString = (value: string) => `'${value.replaceAll("'", "''")}'`;

function psqlArgs() {
	const containerId = process.env.TEST_DATABASE_CONTAINER_ID;
	if (!containerId) {
		throw new Error("TEST_DATABASE_CONTAINER_ID is not set");
	}
	return [
		containerId,
		"psql",
		"-X",
		"-U",
		"test-user",
		"-d",
		"test-db",
		"-v",
		"ON_ERROR_STOP=1",
	];
}

function runTestDatabaseSql(sql: string, extraArgs: string[] = []) {
	return execFileSync(
		"docker",
		["exec", ...psqlArgs(), ...extraArgs, "-c", sql],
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

export function createTestAccessLink(
	userId: string,
	isAccountDefault = false,
	allowEdits = true,
) {
	const id = `acl_${randomUUID()}`;
	executeTestDatabaseSql(
		`INSERT INTO access_link (id, user_id, name, is_account_default, is_mutation_allowed) VALUES (${sqlString(id)}, ${sqlString(userId)}, 'Security regression access link', ${isAccountDefault}, ${allowEdits})`,
	);
	return id;
}

export function countUnexpiredSessions(userId: string) {
	return queryTestDatabaseJson<number>(
		`SELECT count(*) FROM application_cache
		 WHERE value -> 'UserSession' ->> 'user_id' = ${sqlString(userId)}
		 AND expires_at > now()`,
	);
}

export function orderedExerciseIds(ids: string[]) {
	return queryTestDatabaseJson<string[]>(
		`SELECT json_agg(id ORDER BY id) FROM exercise WHERE id IN (${ids.map(sqlString).join(",")})`,
	);
}

function waitForBlockedSession(blocker: number) {
	return vi.waitFor(
		() => {
			const pid = queryTestDatabaseJson<number | null>(
				`SELECT coalesce(min(pid)::text, 'null') FROM pg_stat_activity WHERE ${blocker} = ANY(pg_blocking_pids(pid))`,
			);
			if (!pid)
				throw new Error(`No query blocked by PostgreSQL session ${blocker}`);
			return pid;
		},
		{ timeout: 5000 },
	);
}

export async function disableDuringTokenIssuance(
	userId: string,
	issueToken: () => Promise<unknown>,
	finalState: "disabled" | "reactivated" = "disabled",
) {
	const session = spawn("docker", ["exec", "-i", ...psqlArgs(), "-qAt"]);
	const closed = once(session, "close");
	const lines = createInterface({ input: session.stdout });
	try {
		session.stdin.write(`BEGIN;
			SET LOCAL idle_in_transaction_session_timeout = '20s';
			UPDATE "user" SET is_disabled = true WHERE id = ${sqlString(userId)};
			SELECT pg_backend_pid();\n`);
		const { value } = await lines[Symbol.asyncIterator]().next();
		if (!Number(value)) throw new Error("Could not lock the user");
		const issuance = issueToken();
		await Promise.race([
			waitForBlockedSession(Number(value)),
			issuance.then(() => {
				throw new Error("Issued a token while the account was being disabled");
			}),
		]);
		if (finalState === "reactivated") {
			session.stdin.write(`
				UPDATE access_link SET is_revoked = true WHERE user_id = ${sqlString(userId)};
				UPDATE application_cache SET expires_at = ${sqlString(new Date().toISOString())}
				 WHERE value -> 'UserSession' ->> 'user_id' = ${sqlString(userId)};
				UPDATE "user" SET is_disabled = false WHERE id = ${sqlString(userId)};\n`);
		}
		session.stdin.write("COMMIT;\n");
		return await issuance;
	} finally {
		session.stdin.end();
		await closed;
	}
}

export function overlapWorkoutSaves(
	userId: string,
	lockedExercise: string,
	first: () => Promise<string>,
	second: () => Promise<string>,
	earlierExercise?: string,
) {
	const filter = (id: string) =>
		`user_id = ${sqlString(userId)} AND exercise_id = ${sqlString(id)}`;
	return overlapSaves(
		`user_to_entity WHERE ${filter(lockedExercise)}`,
		first,
		second,
		() => {
			if (!earlierExercise) return;
			const unlocked = queryTestDatabaseJson<boolean>(
				`SELECT to_json(EXISTS (SELECT 1 FROM user_to_entity WHERE ${filter(earlierExercise)} FOR UPDATE SKIP LOCKED))`,
			);
			if (unlocked)
				throw new Error(
					"The first save did not lock the earlier exercise first",
				);
		},
	);
}

export function overlapIntegrationSaves<T>(
	integrationId: string,
	first: () => Promise<T>,
	second: () => Promise<T>,
) {
	return overlapSaves(
		`integration WHERE id = ${sqlString(integrationId)}`,
		first,
		second,
	);
}

async function overlapSaves<T>(
	row: string,
	first: () => Promise<T>,
	second: () => Promise<T>,
	afterFirstBlocked?: () => void,
) {
	const saves: Promise<T>[] = [];
	const session = spawn("docker", ["exec", "-i", ...psqlArgs(), "-qAt"]);
	const closed = once(session, "close");
	const lines = createInterface({ input: session.stdout });
	try {
		session.stdin.write(`BEGIN;
			SET LOCAL idle_in_transaction_session_timeout = '20s';
			SELECT coalesce((SELECT pg_backend_pid() FROM ${row} FOR UPDATE), 0);\n`);
		const { value } = await lines[Symbol.asyncIterator]().next();
		let blocker = Number(value);
		if (!blocker)
			throw new Error("Could not lock the row for overlapping saves");
		for (const start of [first, second]) {
			const save = start();
			saves.push(save);
			blocker = await Promise.race([
				waitForBlockedSession(blocker),
				save.then(() => {
					throw new Error("Save finished before the lock was released");
				}),
			]);
			if (start === first) afterFirstBlocked?.();
		}
	} finally {
		session.stdin.end("ROLLBACK;\n");
		await closed;
		await Promise.allSettled(saves);
	}
	return Promise.all(saves);
}

export function recordTestViewing(userId: string, metadataId: string) {
	executeTestDatabaseSql(`
		INSERT INTO seen (id, user_id, metadata_id, providers_consumed_on)
		VALUES (${sqlString(randomUUID())}, ${sqlString(userId)}, ${sqlString(metadataId)}, '{}')
	`);
}
