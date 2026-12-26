import {
	uploadContentTypeExtensions,
	uploadContentTypes,
} from "@ryot-io/contract/modules/assets/upload-policy";
import type { MigrationReportDetail } from "@ryot-io/contract/modules/instance-admin/migration-report";
import { UserId } from "@ryot-io/contract/schema/brands";
import { ManagedAssetsRepository } from "@ryot-io/kernel-backend/modules/assets/storage/managed-assets-repository";
import { DatabaseSession } from "@ryot-io/kernel-backend/platform/db/session";
import { S3Service } from "@ryot-io/kernel-backend/platform/storage/s3";
import { entity } from "@ryot-io/kernel-backend/schema/tables/entities";
import { event } from "@ryot-io/kernel-backend/schema/tables/events";
import { CryptoHasher } from "bun";
import { eq, sql } from "drizzle-orm";
import { Clock, Effect, Stream } from "effect";
import type * as SqlConnection from "effect/sql/SqlConnection";

import { buildReportSql, insertAnomalyReport, type ReportEntry } from "./shared";

type JsonRecord = Record<string, unknown>;

type LegacyS3AssetReference = { key: string; itemName: string; userId: null | string };

type LegacyS3Row = {
	id: string;
	itemName: string;
	userId: null | string;
	properties: JsonRecord;
	source: "event" | "entity";
};

type LegacyS3AssetMigrationResult = {
	deleted: number;
	discovered: number;
	updatedRows: number;
	elapsedSeconds: number;
	deletionFailures: number;
	managedAssetRows: number;
	referencesMigrated: number;
	unresolved: ReadonlyArray<MigrationReportDetail>;
};

const isJsonRecord = (value: unknown): value is JsonRecord =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const referenceKey = (userId: null | string, key: string) => `${userId ?? ""}\u0000${key}`;

const collectS3Keys = (value: unknown, keys: Set<string>) => {
	if (Array.isArray(value)) {
		for (const child of value) {
			collectS3Keys(child, keys);
		}
		return;
	}
	if (!isJsonRecord(value)) {
		return;
	}
	if (value["type"] === "s3" && typeof value["key"] === "string") {
		keys.add(value["key"]);
	}
	for (const child of Object.values(value)) {
		collectS3Keys(child, keys);
	}
};

const rewriteS3Keys = (
	value: unknown,
	userId: string,
	replacements: ReadonlyMap<string, string>,
): [unknown, boolean] => {
	if (Array.isArray(value)) {
		let changed = false;
		const rewritten: unknown[] = [];
		for (const child of value) {
			const [next, childChanged] = rewriteS3Keys(child, userId, replacements);
			rewritten.push(next);
			if (childChanged) {
				changed = true;
			}
		}
		if (!changed) {
			return [value, false];
		}
		return [rewritten, true];
	}
	if (!isJsonRecord(value)) {
		return [value, false];
	}

	let changed = false;
	const rewritten: JsonRecord = { ...value };
	if (value["type"] === "s3" && typeof value["key"] === "string") {
		const replacement = replacements.get(referenceKey(userId, value["key"]));
		if (replacement !== undefined) {
			rewritten["key"] = replacement;
			changed = true;
		}
	}
	for (const [key, child] of Object.entries(value)) {
		const [next, childChanged] = rewriteS3Keys(child, userId, replacements);
		if (childChanged) {
			rewritten[key] = next;
			changed = true;
		}
	}
	return [changed ? rewritten : value, changed];
};

const isUploadContentType = (value: string): value is keyof typeof uploadContentTypeExtensions =>
	(uploadContentTypes as readonly string[]).includes(value);

const resolvePermanentExtension = (contentType: string) => {
	const normalized = contentType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
	if (isUploadContentType(normalized)) {
		return uploadContentTypeExtensions[normalized][0];
	}
	return normalized === "application/octet-stream" ? "bin" : null;
};

const ownerNamespace = (userId: string) => new CryptoHasher("sha256").update(userId).digest("hex");

const failureSentences = {
	"no-owner": "was not copied because it has no owner.",
	"storage-not-set-up": "was not copied because file storage is not set up.",
	"unsupported-type": "was not copied because Ryot does not support its file type.",
	"copy-failed":
		"could not be copied. Check that the original file is in S3 and that Ryot can read and write to the bucket.",
};

const failed = (reason: keyof typeof failureSentences) => ({ reason, key: null });

const unresolvedDetail = (
	asset: LegacyS3AssetReference,
	reason: keyof typeof failureSentences,
): MigrationReportDetail => {
	const fileName = asset.key.slice(asset.key.lastIndexOf("/") + 1);
	return {
		key: asset.key,
		label: fileName,
		sentence: `${fileName}, attached to ${asset.itemName}, ${failureSentences[reason]}`,
		provenance: [
			{ key: "file", value: asset.key },
			{ key: "item", value: asset.itemName },
			{ key: "reason", value: reason },
		],
	};
};

const migrateAsset = (
	s3: S3Service["Service"],
	repository: ManagedAssetsRepository["Service"],
	asset: LegacyS3AssetReference,
) =>
	Effect.gen(function* () {
		if (asset.userId === null) {
			return failed("no-owner");
		}
		if (!s3.isConfigured) {
			return failed("storage-not-set-up");
		}

		const info = yield* s3.statObject(asset.key);
		const size = info.size;
		const contentType = info.type.split(";", 1)[0]?.trim().toLowerCase() ?? "";
		const extension = resolvePermanentExtension(contentType);
		if (extension === null) {
			return failed("unsupported-type");
		}
		if (!Number.isSafeInteger(size) || size < 0) {
			return failed("copy-failed");
		}

		const hasher = new CryptoHasher("sha256");
		const source = yield* s3.openObject(asset.key);
		yield* Stream.runForEach(source, (chunk) =>
			Effect.sync(() => {
				hasher.update(chunk);
			}),
		);
		const sha256 = hasher.digest("hex");
		const key = `permanent/${ownerNamespace(asset.userId)}_${sha256}.${extension}`;

		yield* s3.writeObject(key, yield* s3.openObject(asset.key), contentType);
		yield* repository.registerPermanentOwnedObject({
			key,
			size,
			sha256,
			contentType,
			provider: "s3",
			ownerUserId: UserId.make(asset.userId),
		});
		return { key, reason: null };
	}).pipe(Effect.catchCause(() => Effect.succeed(failed("copy-failed"))));

export const migrateLegacyS3Assets = Effect.gen(function* () {
	const startedAt = yield* Clock.currentTimeMillis;
	const session = yield* DatabaseSession;
	const s3 = yield* S3Service;
	const repository = yield* ManagedAssetsRepository;
	const rows = yield* session.run((database) =>
		database.execute<LegacyS3Row>(
			sql`
				SELECT "id", "user_id" AS "userId", "name" AS "itemName", "properties", 'entity' AS "source"
				FROM "entity"
				WHERE jsonb_path_exists("properties", '$.** ? (@.type == "s3")')
				UNION ALL
				SELECT "event"."id", "event"."user_id" AS "userId", "entity"."name" AS "itemName",
					"event"."properties", 'event' AS "source"
				FROM "event"
				INNER JOIN "entity" ON "entity"."id" = "event"."entity_id"
				WHERE jsonb_path_exists("event"."properties", '$.** ? (@.type == "s3")')
			`,
			"objects",
		),
	);
	const references = new Map<string, LegacyS3AssetReference>();
	for (const row of rows) {
		const keys = new Set<string>();
		collectS3Keys(row.properties, keys);
		for (const key of keys) {
			references.set(referenceKey(row.userId, key), {
				key,
				userId: row.userId,
				itemName: row.itemName,
			});
		}
	}

	const replacements = new Map<string, string>();
	const managedAssetKeys = new Set<string>();
	const migratedKeys = new Set<string>();
	const retainedKeys = new Set<string>();
	const unresolved: MigrationReportDetail[] = [];
	for (const asset of references.values()) {
		const { reason, key: replacement } = yield* migrateAsset(s3, repository, asset);
		if (replacement === null) {
			retainedKeys.add(asset.key);
			unresolved.push(unresolvedDetail(asset, reason));
		} else {
			replacements.set(referenceKey(asset.userId, asset.key), replacement);
			managedAssetKeys.add(replacement);
			migratedKeys.add(asset.key);
		}
	}

	let updatedRows = 0;
	for (const row of rows) {
		if (row.userId === null) {
			continue;
		}
		const [properties, changed] = rewriteS3Keys(row.properties, row.userId, replacements);
		if (!changed) {
			continue;
		}
		if (!isJsonRecord(properties)) {
			throw new Error(
				`legacy S3 assets -> managed_asset: rewriting attachment keys on ${row.source} ${row.id} produced something that is not a JSON object, so its properties would be corrupted. This is a defect in this migration rather than in the legacy data. Keep the dump and report it; retrying will not change the result.`,
			);
		}
		if (row.source === "entity") {
			yield* session.run((database) =>
				database
					.update(entity)
					.set({
						properties,
						contentGeneration: sql`${entity.contentGeneration} + CASE WHEN ${entity.properties} IS DISTINCT FROM ${JSON.stringify(properties)}::jsonb THEN 1 ELSE 0 END`,
					})
					.where(eq(entity.id, row.id)),
			);
		} else {
			yield* session.run((database) =>
				database.update(event).set({ properties }).where(eq(event.id, row.id)),
			);
		}
		updatedRows += 1;
	}

	let deleted = 0;
	let deletionFailures = 0;
	for (const key of migratedKeys) {
		if (retainedKeys.has(key) || managedAssetKeys.has(key)) {
			continue;
		}
		const removed = yield* s3.deleteObject(key).pipe(
			Effect.as(true),
			Effect.catchCause(() => Effect.succeed(false)),
		);
		if (removed) {
			deleted += 1;
		} else {
			deletionFailures += 1;
		}
	}

	const elapsedSeconds = ((yield* Clock.currentTimeMillis) - startedAt) / 1000;
	return {
		deleted,
		unresolved,
		updatedRows,
		elapsedSeconds,
		deletionFailures,
		discovered: references.size,
		referencesMigrated: replacements.size,
		managedAssetRows: managedAssetKeys.size,
	} satisfies LegacyS3AssetMigrationResult;
});

const buildLegacyS3AssetReportSql = (result: LegacyS3AssetMigrationResult) => {
	const entries: ReportEntry[] = [
		{ count: String(result.discovered), message: "asset locator(s) discovered" },
		{
			count: String(result.referencesMigrated),
			message: "asset locator(s) migrated to managed_asset",
		},
		{ count: String(result.managedAssetRows), message: "managed_asset row(s) available" },
		{
			count: String(result.updatedRows),
			message: "entity/event row(s) updated with managed asset keys",
		},
		{ count: String(result.deleted), message: "legacy S3 object(s) deleted" },
	];
	if (result.deletionFailures > 0) {
		entries.push({
			level: "warning" as const,
			code: "asset-deletion-failed",
			count: String(result.deletionFailures),
			message:
				"Some legacy files were copied into managed storage but could not be deleted afterwards. Nothing is missing — the migrated data is complete — but the leftover copies still occupy space in the bucket and can be removed by hand. Per-file detail is not recorded for attachments.",
		});
	}
	return `
		DO $$
		DECLARE started_at timestamptz := clock_timestamp() - (${result.elapsedSeconds} * interval '1 second');
		BEGIN
			${buildReportSql("legacy S3 assets -> managed_asset", entries)}
		END $$;
	`;
};

export const reportLegacyS3Assets = Effect.fn("reportLegacyS3Assets")(function* (
	connection: SqlConnection.Connection,
	result: LegacyS3AssetMigrationResult,
) {
	if (result.unresolved.length > 0) {
		yield* insertAnomalyReport(connection, {
			details: result.unresolved,
			count: result.unresolved.length,
			code: "asset-locator-unresolved",
			elapsedSeconds: result.elapsedSeconds,
			phase: "legacy S3 assets -> managed_asset",
			message:
				"Ryot could not copy some attachments into managed storage. The original references were kept, but Ryot cannot serve these files or clean them up automatically. Each file is listed with its item and the reason.",
		});
	}
	yield* connection.executeRaw(buildLegacyS3AssetReportSql(result), []);
});
