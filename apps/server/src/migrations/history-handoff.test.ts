import { expect } from "bun:test";

import { AuthRepository } from "@ryot-app/kernel-backend/modules/accounts/auth/repository";
import { MediaHistoryDocument } from "@ryot-app/media-plugin/shared/media-history";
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

/** A start under a key that admitted a run returns it, so user A's part reads as admitted. */
const admittedOrNot = (outcome: "source-not-ready" | "source-unavailable") => (userId: string) =>
	userId === "user-a" ? "admitted" : outcome;

const decodeDocument = (part: undefined | HistoryPart) =>
	Schema.decodeEffect(Schema.fromJsonString(MediaHistoryDocument))(
		new TextDecoder().decode(part?.bytes),
	);

layer(Layer.provideMerge(AuthRepository.layer, legacyDatabaseLayer("legacy_history_handoff")))(
	(test) => {
		test.effect(
			"admits each user's history under its parts' hashes across failures, deferrals and restarts, and drops the staging once no user waits",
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

						const waiting: Array<{ userId: string; part: HistoryPart }> = [];
						yield* handOff(waiting, admittedOrNot("source-not-ready"));
						expect(waiting).toEqual<unknown>([
							{ part: userAPart, userId: "user-a" },
							{ part: userBPart, userId: "user-b" },
						]);
						expect(yield* stagingPresent()).toEqual([{ present: true }]);
						expect(yield* handoffReports()).toEqual([]);

						const resumed: Array<{ userId: string; part: HistoryPart }> = [];
						yield* handOff(resumed, admittedOrNot("source-unavailable"));
						expect(resumed.map(({ userId }) => userId)).toEqual(["user-a", "user-b"]);
						expect(yield* stagingPresent()).toEqual([{ present: false }]);
						expect(yield* handoffReports()).toEqual([
							{ count: 1, message: "Media history import run(s) hold handed-off records" },
							{
								count: 1,
								message:
									"user(s) disabled or deleted before admission keep their handed-off records unimported",
							},
							{
								count: 1,
								message:
									"user(s) without the Media history import keep their handed-off records unimported",
							},
						]);

						const restarted: Array<{ userId: string; part: HistoryPart }> = [];
						yield* handOff(restarted, () => "admitted");
						expect(restarted).toEqual([]);
						expect(yield* handoffReports()).toHaveLength(3);
					}),
				),
		);
	},
);
