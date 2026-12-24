import { expect } from "bun:test";

import { AuthRepository } from "@ryot-io/kernel-backend/modules/accounts/auth/repository";
import { MediaHistoryItem } from "@ryot-io/media-plugin/shared/media-history";
import { layer } from "@voila.dev/effect-bun-test";
import { CryptoHasher } from "bun";
import { Effect, Layer, Schema } from "effect";

import {
	handOffLegacyHistory,
	type HistoryPart,
	LegacyHistoryAdmission,
	LegacyHistoryAdmissionError,
} from "./history-handoff";
import {
	migrateLegacyHistory,
	seedLegacyHistory,
	userAEvents,
} from "./history-handoff.test-support";
import { legacyDatabaseLayer } from "./legacy-database.test-support";
import { withReservedConnection } from "./shared";

const handOff = (
	calls: Array<{ userId: string; part: HistoryPart }>,
	outcome: (userId: string) => "failed" | "admitted" | "source-not-ready" | "source-unavailable",
) =>
	handOffLegacyHistory.pipe(
		Effect.provideService(LegacyHistoryAdmission, {
			admit: (user, part) =>
				Effect.suspend(() => {
					calls.push({ part, userId: user.id });
					const result = outcome(user.id);
					return result === "failed"
						? Effect.fail(new LegacyHistoryAdmissionError({ reason: "admission failed" }))
						: Effect.succeed(result);
				}),
		}),
	);

const admittedOrNot = (outcome: "source-not-ready" | "source-unavailable") => (userId: string) =>
	userId === "user-a" ? "admitted" : outcome;

const decodeDocument = (part: undefined | HistoryPart) =>
	Schema.decodeEffect(Schema.fromJsonString(Schema.Array(MediaHistoryItem)))(
		new TextDecoder().decode(part?.bytes),
	);

layer(Layer.provideMerge(AuthRepository.layer, legacyDatabaseLayer("legacy_history_handoff")))(
	(test) => {
		test.effect(
			"admits each user's history under its parts' hashes across failures, deferrals and restarts, keeps disabled users' rows until they are enabled, and drops the staging once no rows remain",
			() =>
				withReservedConnection((connection) =>
					Effect.gen(function* () {
						yield* seedLegacyHistory(connection);
						yield* migrateLegacyHistory(connection);
						yield* connection.executeRaw(
							`UPDATE "user" SET "disabled_at" = now() WHERE "id" = 'user-c'`,
							[],
						);
						const handoffReports = () =>
							connection.execute(
								`SELECT "count", "message" FROM "migration_report"
							WHERE "phase" = 'history handoff -> import runs' ORDER BY "seq"`,
								[],
								undefined,
							);
						const stagingPresent = () =>
							connection.execute(
								`SELECT to_regclass('"legacy_history_handoff"') IS NOT NULL AS "present"`,
								[],
								undefined,
							);

						const stagedUsers = () =>
							connection.execute(
								`SELECT DISTINCT "user_id" AS "userId" FROM "legacy_history_handoff" ORDER BY "user_id"`,
								[],
								undefined,
							);

						const deferred: Array<{ userId: string; part: HistoryPart }> = [];
						yield* handOff(deferred, (userId) => (userId === "user-a" ? "admitted" : "failed"));
						expect(deferred.map(({ userId }) => userId)).toEqual(["user-a", "user-b"]);
						expect(yield* stagingPresent()).toEqual([{ present: true }]);
						expect(yield* handoffReports()).toEqual([]);
						expect(yield* decodeDocument(deferred[0]?.part)).toEqual([
							{
								externalId: "1399",
								title: "Synthetic Show",
								entitySchemaSlug: "show",
								providerSlug: "show.tmdb",
								events: [
									userAEvents.seenComplete,
									userAEvents.seenProgress,
									userAEvents.reviewEpisode,
									userAEvents.reviewSeason,
								],
							},
						]);

						const [userAPart, userBPart] = deferred.map(({ part }) => part);
						const hash = new CryptoHasher("sha256").update(userAPart?.bytes ?? "").digest("hex");
						expect(userAPart).toMatchObject({
							hash,
							fileName: `media-history-${hash.slice(0, 16)}.json`,
						});

						expect(
							yield* connection.execute(
								`SELECT source_id, operation_id FROM upgrade_outcome WHERE admission_key=$1 AND user_id='user-a' ORDER BY operation_id`,
								[hash],
								undefined,
							),
						).toEqual([
							{ source_id: "seen-complete", operation_id: '["media-event",0,0]' },
							{ source_id: "seen-progress", operation_id: '["media-event",0,1]' },
							{ source_id: "review-episode", operation_id: '["media-event",0,2]' },
							{ source_id: "review-season", operation_id: '["media-event",0,3]' },
						]);
						expect(
							yield* connection.execute(
								`SELECT status,count(*)::int AS total FROM upgrade_outcome WHERE user_id='user-a' GROUP BY status ORDER BY status`,
								[],
								undefined,
							),
						).toEqual([
							{ total: 1, status: "attention" },
							{ total: 2, status: "omitted" },
							{ total: 4, status: "pending" },
							{ total: 2, status: "transferred" },
						]);
						expect(
							yield* connection.execute(
								`SELECT entity_id,reason FROM upgrade_outcome WHERE source_id='seen-dropped'`,
								[],
								undefined,
							),
						).toEqual([{ entity_id: "show", reason: "partial" }]);
						const waiting: Array<{ userId: string; part: HistoryPart }> = [];
						yield* handOff(waiting, admittedOrNot("source-not-ready"));
						expect(waiting).toEqual<unknown>([
							{ part: userAPart, userId: "user-a" },
							{ part: userBPart, userId: "user-b" },
						]);
						expect(yield* stagingPresent()).toEqual([{ present: true }]);
						expect(yield* handoffReports()).toEqual([]);

						yield* connection.executeRaw(
							`UPDATE upgrade_outcome SET run_id='removed-run' WHERE user_id='user-a' AND admission_key IS NOT NULL`,
							[],
						);
						const resumed: Array<{ userId: string; part: HistoryPart }> = [];
						yield* handOff(resumed, admittedOrNot("source-unavailable"));
						expect(resumed.map(({ userId }) => userId)).toEqual(["user-b"]);
						expect(
							yield* connection.execute(
								`SELECT user_id,status,reason FROM upgrade_outcome WHERE user_id IN ('user-b','user-d') ORDER BY user_id`,
								[],
								undefined,
							),
						).toEqual([
							{ user_id: "user-b", status: "attention", reason: "unavailable" },
							{ user_id: "user-d", status: "pending", reason: "waiting" },
						]);
						expect(yield* stagedUsers()).toEqual([{ userId: "user-c" }, { userId: "user-d" }]);
						const firstReports = [
							{ count: 1, message: "Media history import run(s) hold handed-off records" },
							{
								count: 2,
								message:
									"disabled user(s) keep their handed-off records staged until they are enabled and the server restarts",
							},
							{
								count: 1,
								message:
									"user(s) without the Media history import keep their handed-off records unimported",
							},
						];
						expect(yield* handoffReports()).toEqual(firstReports);

						const stillDisabled: Array<{ userId: string; part: HistoryPart }> = [];
						yield* handOff(stillDisabled, () => "admitted");
						expect(stillDisabled).toEqual([]);
						expect(yield* stagedUsers()).toEqual([{ userId: "user-c" }, { userId: "user-d" }]);
						expect(yield* handoffReports()).toEqual(firstReports);

						yield* connection.executeRaw(`UPDATE "user" SET "disabled_at" = NULL`, []);
						const enabled: Array<{ userId: string; part: HistoryPart }> = [];
						yield* handOff(enabled, () => "admitted");
						expect(enabled.map(({ userId }) => userId)).toEqual(["user-c", "user-d"]);
						expect(yield* stagingPresent()).toEqual([{ present: false }]);
						expect(yield* handoffReports()).toEqual([
							...firstReports,
							{ count: 2, message: "Media history import run(s) hold handed-off records" },
						]);

						const restarted: Array<{ userId: string; part: HistoryPart }> = [];
						yield* handOff(restarted, () => "admitted");
						expect(restarted).toEqual([]);
						expect(yield* handoffReports()).toHaveLength(4);
					}),
				),
		);
	},
);
