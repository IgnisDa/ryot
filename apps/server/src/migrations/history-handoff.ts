import type { CurrentUserValue } from "@ryot-io/contract/auth-middleware";
import { UPLOAD_MAX_FILE_BYTES } from "@ryot-io/contract/modules/assets/upload-policy";
import { definitionOwner } from "@ryot-io/contract/modules/plugins/references";
import { UserId } from "@ryot-io/contract/schema/brands";
import { AuthRepository } from "@ryot-io/kernel-backend/modules/accounts/auth/repository";
import { UploadServicesLive } from "@ryot-io/kernel-backend/modules/assets/layer";
import { UploadIntentsService } from "@ryot-io/kernel-backend/modules/assets/uploads/intents";
import { ImportsServiceLive } from "@ryot-io/kernel-backend/modules/imports/layer";
import { ImportsService } from "@ryot-io/kernel-backend/modules/imports/service";
import {
	mediaEventOperationId,
	MediaHistoryEvent,
	MediaHistoryItem,
} from "@ryot-io/media-plugin/shared/media-history";
import { CryptoHasher } from "bun";
import { Clock, Context, Effect, Layer, Schema } from "effect";

import { historyHandoffTable } from "./history-handoff-sql";
import {
	buildReportSql,
	getLatestReportSequence,
	logReportRows,
	withReservedConnection,
} from "./shared";

const handoffPhase = "history handoff -> import runs";

const mediaHistorySource = "media-history";

const StagedRow = Schema.Struct({
	kind: Schema.String,
	title: Schema.String,
	sourceId: Schema.String,
	pluginId: Schema.String,
	event: MediaHistoryEvent,
	externalId: Schema.String,
	providerSlug: Schema.String,
	parentEntityId: Schema.String,
	entitySchemaSlug: Schema.String,
});

/** A part of a user's history document; its SHA-256 `hash` is the admission key of its import run. */
export type HistoryPart = {
	hash: string;
	pluginId: string;
	fileName: string;
	bytes: Uint8Array;
	operations: { kind: string; sourceId: string; operationId: string }[];
};

type StagedRow = typeof StagedRow.Type;

export class LegacyHistoryAdmissionError extends Schema.TaggedError<
	LegacyHistoryAdmissionError,
	{ readonly brand: unique symbol }
>()("LegacyHistoryAdmissionError", { reason: Schema.Defect() }) {}

export class LegacyHistoryAdmission extends Context.Service<
	LegacyHistoryAdmission,
	{
		readonly admit: (
			user: CurrentUserValue,
			part: HistoryPart,
		) => Effect.Effect<
			"admitted" | "source-not-ready" | "source-unavailable",
			LegacyHistoryAdmissionError
		>;
	}
>()("@ryot-io/server/migrations/history-handoff/LegacyHistoryAdmission") {}

const encodeItem = Schema.encodeEffect(Schema.fromJsonString(MediaHistoryItem));

const encoder = new TextEncoder();

const buildHistoryParts = Effect.fn("buildHistoryParts")(function* (
	rows: ReadonlyArray<StagedRow>,
) {
	const items: Array<{
		pluginId: string;
		sources: StagedRow[];
		parentEntityId: string;
		item: MediaHistoryItem & { events: Array<StagedRow["event"]> };
	}> = [];
	for (const row of rows) {
		const current = items.at(-1);
		if (current?.parentEntityId === row.parentEntityId) {
			current.sources.push(row);
			current.item.events.push(row.event);
			continue;
		}
		items.push({
			sources: [row],
			pluginId: row.pluginId,
			parentEntityId: row.parentEntityId,
			item: {
				title: row.title,
				events: [row.event],
				externalId: row.externalId,
				providerSlug: row.providerSlug,
				entitySchemaSlug: row.entitySchemaSlug,
			},
		});
	}
	const parts: HistoryPart[] = [];
	let pending:
		| undefined
		| { size: number; pluginId: string; encoded: string[]; operations: HistoryPart["operations"] };
	const flush = () => {
		if (pending) {
			const bytes = encoder.encode(`[${pending.encoded.join(",")}]`);
			const hash = new CryptoHasher("sha256").update(bytes).digest("hex");
			parts.push({
				hash,
				bytes,
				pluginId: pending.pluginId,
				operations: pending.operations,
				fileName: `media-history-${hash.slice(0, 16)}.json`,
			});
		}
	};
	for (const { item, sources, pluginId } of items) {
		const encoded = yield* encodeItem(item).pipe(Effect.orDie);
		const size = encoder.encode(encoded).length + 1;
		if (pending && (pending.pluginId !== pluginId || pending.size + size > UPLOAD_MAX_FILE_BYTES)) {
			flush();
			pending = undefined;
		}
		pending ??= { size: 1, pluginId, encoded: [], operations: [] };
		for (const [eventIndex, source] of sources.entries()) {
			pending.operations.push({
				kind: source.kind,
				sourceId: source.sourceId,
				operationId: mediaEventOperationId(pending.encoded.length, eventIndex),
			});
		}
		pending.encoded.push(encoded);
		pending.size += size;
	}
	flush();
	return parts;
});

const decodePresence = Schema.decodeUnknownEffect(
	Schema.Array(Schema.Struct({ present: Schema.Boolean })),
);

const decodeUserIds = Schema.decodeUnknownEffect(
	Schema.Array(Schema.Struct({ userId: Schema.String })),
);

const decodeStagedRows = Schema.decodeUnknownEffect(Schema.Array(StagedRow));

const findUserIds = withReservedConnection((connection) =>
	Effect.gen(function* () {
		const [table] = yield* connection
			.execute(
				`SELECT to_regclass('"${historyHandoffTable}"') IS NOT NULL AS "present"`,
				[],
				undefined,
			)
			.pipe(Effect.flatMap(decodePresence));
		if (!table?.present) {
			return null;
		}
		const users = yield* connection
			.execute(
				`SELECT DISTINCT "user_id" AS "userId" FROM "${historyHandoffTable}" ORDER BY "user_id"`,
				[],
				undefined,
			)
			.pipe(Effect.flatMap(decodeUserIds));
		return users.map(({ userId }) => userId);
	}).pipe(Effect.orDie),
);

const readStagedRows = (userId: string) =>
	withReservedConnection((connection) =>
		connection
			.execute(
				`SELECT legacy_kind AS kind,legacy_record_id AS "sourceId","plugin_id" AS "pluginId", "parent_entity_id" AS "parentEntityId", "title",
					"external_id" AS "externalId", "provider_slug" AS "providerSlug",
					"entity_schema_slug" AS "entitySchemaSlug", "event"
				FROM "${historyHandoffTable}" WHERE "user_id" = $1
				ORDER BY "parent_entity_id", "legacy_kind" DESC, "legacy_record_id"`,
				[userId],
				undefined,
			)
			.pipe(Effect.flatMap(decodeStagedRows), Effect.orDie),
	);

const decodeBound = Schema.decodeUnknownEffect(
	Schema.Array(Schema.Struct({ count: Schema.Int, admitted: Schema.NullOr(Schema.Boolean) })),
);
const bindPart = (userId: string, part: HistoryPart) =>
	withReservedConnection((connection) =>
		Effect.gen(function* () {
			const rows = yield* connection.execute(
				`WITH bound AS (
UPDATE upgrade_outcome o SET admission_key=$2,operation_id=p.operation
FROM unnest($3::text[],$4::text[],$5::text[]) AS p(kind,id,operation)
WHERE o.user_id=$1 AND o.source_kind=p.kind AND o.source_id=p.id
AND (o.admission_key IS NULL OR (o.admission_key=$2 AND o.operation_id=p.operation))
RETURNING o.run_id)
SELECT count(*)::int AS count,bool_and(run_id IS NOT NULL) AS admitted FROM bound`,
				[
					userId,
					part.hash,
					part.operations.map((v) => v.kind),
					part.operations.map((v) => v.sourceId),
					part.operations.map((v) => v.operationId),
				],
				undefined,
			);
			const [bound] = yield* decodeBound(rows);
			if (bound?.count !== part.operations.length) {
				return yield* Effect.die(new Error("History source mapping changed before admission"));
			}
			return bound.admitted;
		}).pipe(Effect.orDie),
	);

export const handOffLegacyHistory = Effect.gen(function* () {
	const userIds = yield* findUserIds;
	if (userIds === null) {
		return;
	}
	const startedAtMs = yield* Clock.currentTimeMillis;
	const admission = yield* LegacyHistoryAdmission;
	const users = yield* AuthRepository;
	let runs = 0;
	let deletedUsers = 0;
	let unavailableUsers = 0;
	let waitingUsers = 0;
	const disabledUserIds: string[] = [];
	for (const userId of userIds) {
		const user = yield* users.findUserById(userId).pipe(Effect.orDie);
		if (!user) {
			deletedUsers++;
			continue;
		}
		if (user.disabledAt !== null) {
			disabledUserIds.push(userId);
			continue;
		}
		const currentUser = {
			name: user.name,
			email: user.email,
			image: user.image,
			id: UserId.make(user.id),
			preferences: user.preferences,
		};
		for (const part of yield* buildHistoryParts(yield* readStagedRows(userId))) {
			if (yield* bindPart(userId, part)) {
				runs++;
				continue;
			}
			const outcome = yield* admission
				.admit(currentUser, part)
				.pipe(
					Effect.catch((error) =>
						Effect.logError(
							`history handoff -> import runs: a Media history import run could not be admitted, so the user's handed-off watches and reviews stay staged in "${historyHandoffTable}". Fix the cause and restart the server; admitted runs are not admitted again.`,
							error.reason,
						).pipe(Effect.annotateLogs({ userId }), Effect.as("failed" as const)),
					),
				);
			if (outcome === "admitted") {
				runs++;
				continue;
			}
			yield* withReservedConnection((connection) =>
				connection
					.executeRaw(
						`UPDATE "upgrade_outcome" SET status='attention',reason=$3 WHERE user_id=$1 AND admission_key=$2 AND run_id IS NULL`,
						[userId, part.hash, outcome === "source-unavailable" ? "unavailable" : "setup"],
					)
					.pipe(Effect.orDie),
			);
			if (outcome === "source-unavailable") {
				unavailableUsers++;
			} else {
				waitingUsers++;
			}
			break;
		}
	}
	if (waitingUsers > 0) {
		yield* Effect.logWarning(
			`Handed-off legacy history of ${waitingUsers} user(s) waits for their Media history import to be admitted; resolve the logged cause or configure the Media plugin's providers, then restart the server`,
		);
		return;
	}
	if (disabledUserIds.length === userIds.length) {
		yield* Effect.logInfo(
			`Handed-off legacy history of ${disabledUserIds.length} disabled user(s) stays staged until they are enabled; restart the server after enabling them to admit their Media history imports`,
		);
		return;
	}
	const elapsedSeconds = ((yield* Clock.currentTimeMillis) - startedAtMs) / 1000;
	yield* withReservedConnection((connection) =>
		Effect.gen(function* () {
			const reportSequence = yield* getLatestReportSequence(connection);
			yield* connection.execute(
				`DROP TABLE IF EXISTS "_history_handoff_disabled_users"`,
				[],
				undefined,
			);
			yield* connection.execute(
				`CREATE TEMP TABLE "_history_handoff_disabled_users" AS SELECT unnest($1::text[]) AS "user_id"`,
				[disabledUserIds],
				undefined,
			);
			yield* connection.executeRaw(
				`DO $$
				DECLARE started_at timestamptz := clock_timestamp() - make_interval(secs => ${elapsedSeconds});
				BEGIN
					${buildReportSql(handoffPhase, [
						{ count: String(runs), message: "Media history import run(s) hold handed-off records" },
						...(disabledUserIds.length > 0
							? [
									{
										count: String(disabledUserIds.length),
										message:
											"disabled user(s) keep their handed-off records staged until they are enabled and the server restarts",
									},
								]
							: []),
						...(deletedUsers > 0
							? [
									{
										count: String(deletedUsers),
										message:
											"user(s) deleted before admission keep their handed-off records unimported",
									},
								]
							: []),
						...(unavailableUsers > 0
							? [
									{
										count: String(unavailableUsers),
										message:
											"user(s) without the Media history import keep their handed-off records unimported",
									},
								]
							: []),
					])}
					DELETE FROM "${historyHandoffTable}"
					WHERE "user_id" NOT IN (SELECT "user_id" FROM "_history_handoff_disabled_users");
					IF NOT EXISTS (SELECT 1 FROM "${historyHandoffTable}") THEN
						DROP TABLE "${historyHandoffTable}";
					END IF;
					DROP TABLE "_history_handoff_disabled_users";
				END $$;`,
				[],
			);
			yield* logReportRows(connection, reportSequence);
		}),
	);
});

const LegacyHistoryAdmissionLive = Layer.effect(
	LegacyHistoryAdmission,
	Effect.gen(function* () {
		const imports = yield* ImportsService;
		const uploads = yield* UploadIntentsService;
		return {
			admit: Effect.fn("LegacyHistoryAdmission.admit")(
				function* (user: CurrentUserValue, part: HistoryPart) {
					if (
						(yield* imports.admittedRun(user, {
							admissionKey: part.hash,
							source: mediaHistorySource,
						})) !== null
					) {
						return "admitted" as const;
					}
					const completion = yield* uploads.uploadBytes(
						user,
						{ kind: "temporary", fileName: part.fileName, contentType: "application/json" },
						part.bytes,
					);
					if (!("token" in completion)) {
						return yield* Effect.die(new Error("A temporary upload completed without a token"));
					}
					const admitted = yield* imports
						.startImportRun(
							user,
							{
								uploadToken: completion.token,
								source: { slug: mediaHistorySource, owner: definitionOwner(part.pluginId) },
							},
							{ admissionKey: part.hash },
						)
						.pipe(
							Effect.as("admitted" as const),
							Effect.catchTag("ImportRequestError", (error) => {
								if (error.reason.code === "source-not-ready") {
									return Effect.succeed("source-not-ready" as const);
								}
								if (
									error.reason.code === "source-not-found" ||
									error.reason.code === "workflow-unavailable"
								) {
									return Effect.succeed("source-unavailable" as const);
								}
								return Effect.fail(error);
							}),
						);
					return admitted;
				},
				Effect.mapError((reason) => new LegacyHistoryAdmissionError({ reason })),
			),
		};
	}),
).pipe(Layer.provide(Layer.merge(ImportsServiceLive, UploadServicesLive)));

export const LegacyHistoryHandoffLive = Layer.effectDiscard(handOffLegacyHistory).pipe(
	Layer.provide(Layer.merge(LegacyHistoryAdmissionLive, AuthRepository.layer)),
);
