import { BackupRunId } from "@ryot-io/contract/schema/brands";
import { backupRunRecipe } from "@ryot-io/ryotql-recipes/backups";
import { webRequest } from "@ryot-io/testing/web-request";
import { Effect, Option, Schema } from "effect";
import { unzipSync } from "fflate";

import { requirePresent } from "~/support/assertions";

import type { Client } from "./auth";
import { pollUntil } from "./polling";
import { executeRyotQLRecipe } from "./ryotql";
import { uploadTemporaryArchive } from "./temporary-archive";

export const pollBackupRunUntilTerminal = (client: Client, runId: string) =>
	pollUntil(
		`Backup run '${runId}' to complete`,
		Effect.gen(function* () {
			const run = Option.getOrUndefined(
				yield* executeRyotQLRecipe(client, backupRunRecipe, { id: runId }),
			);
			if (run === undefined) {
				throw new Error(`Backup run '${runId}' not found`);
			}
			return run.status === "completed" || run.status === "failed" ? run : null;
		}),
	);

export const startBackupExport = (client: Client) =>
	Effect.gen(function* () {
		const result = yield* client.call((c) => c.backups.createExport());
		return requirePresent(result.id, "Backup export run id is missing");
	});

export const downloadBackupArchive = (client: Client, runId: string) =>
	Effect.gen(function* () {
		const ticket = yield* client.call((c) =>
			c.backups.createDownloadTicket({ params: { id: BackupRunId.make(runId) } }),
		);
		const response = yield* webRequest(`${client.target.apiUrl}${ticket.url}`);
		if (response.status !== 200) {
			throw new Error(`Could not download backup archive (${response.status})`);
		}

		const contentType = response.headers
			.get("content-type")
			?.split(";", 1)[0]
			?.trim()
			.toLowerCase();
		if (contentType !== "application/zip") {
			throw new Error(`Backup archive has invalid content type '${contentType ?? "missing"}'`);
		}

		const contentDisposition = response.headers.get("content-disposition");
		if (!contentDisposition || !/^attachment(?:;|$)/i.test(contentDisposition.trim())) {
			throw new Error("Backup archive is missing an attachment content disposition");
		}

		const bytes = new Uint8Array(yield* Effect.promise(() => response.arrayBuffer()));
		return { bytes, headers: response.headers };
	});

export const exportAndDownloadBackup = (client: Client) =>
	Effect.gen(function* () {
		const id = yield* startBackupExport(client);
		const run = yield* pollBackupRunUntilTerminal(client, id);
		if (run.status !== "completed") {
			throw new Error(`Backup export '${id}' failed with ${run.failure?.code ?? "unknown"}`);
		}

		const { bytes } = yield* downloadBackupArchive(client, id);
		return { id, run, bytes };
	});

export const restoreBackup = (client: Client, bytes: Uint8Array) =>
	Effect.gen(function* () {
		const uploadToken = yield* uploadTemporaryArchive(client, bytes, { fileName: "backup.zip" });
		const result = yield* client.call((c) => c.backups.createRestore({ payload: { uploadToken } }));
		const id = requirePresent(result.id, "Backup restore run id is missing");
		const run = yield* pollBackupRunUntilTerminal(client, id);
		return { id, run };
	});

export const readBackupSection = (
	bytes: Uint8Array,
	path: "events.ndjson" | "entity-dependencies.ndjson",
) =>
	Effect.forEach(
		new TextDecoder()
			.decode(requirePresent(unzipSync(bytes)[path], `Missing backup section '${path}'`))
			.trimEnd()
			.split("\n")
			.filter((line) => line.length > 0),
		(line) =>
			Schema.decodeEffect(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)))(line),
	);
