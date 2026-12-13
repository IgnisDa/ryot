import type { CurrentUserValue } from "@ryot-io/contract/auth-middleware";
import type {
	RuleChange,
	RuleDraft,
	RuleRecord,
} from "@ryot-io/contract/modules/applications/rules";
import {
	ApplicationActionUnavailable,
	ApplicationConflict,
} from "@ryot-io/contract/modules/applications/schemas";
import { sha256Base64Url } from "@ryot-io/ts-utils/crypto";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { DateTime, Effect } from "effect";

import { publishDerivedDataUpdated } from "#modules/live-updates/publish";
import type { AccountAdmission } from "#modules/mutations/account-admission";
import { DatabaseSession } from "#platform/db/session";

import { questionReader } from "./question-reader";
import type { ApplicationsRepository } from "./repository";

const stale = () => new ApplicationConflict({ reason: { code: "application-stale" } });
const unavailable = () =>
	new ApplicationActionUnavailable({ reason: { code: "action-unavailable" } });
export const meetsRule = (draft: RuleDraft, total: number) =>
	draft.comparison === "below" ? total < draft.target : total >= draft.target;
export const ruleCommands = (
	database: DatabaseSession["Service"],
	repository: ApplicationsRepository["Service"],
	admission: AccountAdmission["Service"],
) => {
	const { runQuestionWithin } = questionReader(database, repository);
	const ruleLibrary = Effect.fnUntraced(function* (user: CurrentUserValue) {
		const rules = (yield* repository.rules(user.id)).map((row) => row.record);
		const channels = (yield* repository.ruleChannels(user.id)).map(({ id, description }) => ({
			id,
			description,
		}));
		return { rules, channels };
	});
	const preview = Effect.fnUntraced(function* (
		user: CurrentUserValue,
		draft: RuleDraft,
		revision: number,
	) {
		const channel = (yield* repository.ruleChannels(user.id)).find((c) => c.id === draft.channelId);
		if (
			draft.kind === "goal"
				? draft.channelId !== null || draft.message !== ""
				: !channel || !draft.message
		) {
			return yield* unavailable();
		}
		const result = yield* runQuestionWithin(user, { question: draft.question });
		const fingerprint = sha256Base64Url(
			stableStringify({
				draft,
				result,
				revision,
				userId: user.id,
				channel: channel?.updatedAt.toISOString(),
			}),
		);
		return { channel, preview: { result, fingerprint, matches: meetsRule(draft, result.total) } };
	});
	const previewRule = Effect.fnUntraced(function* (user: CurrentUserValue, draft: RuleDraft) {
		const previous = (yield* repository.rules(user.id, draft.id))[0];
		const checked = yield* database.transaction(
			preview(user, draft, previous?.record.revision ?? 0),
		);
		yield* repository.rememberDraft(user.id, "owner", "rule", checked.preview.fingerprint);
		return checked.preview;
	});
	const changeRule = (user: CurrentUserValue, change: RuleChange) =>
		database.transaction(
			Effect.gen(function* () {
				const userId = user.id;
				yield* admission.admitAccount(userId);
				yield* database.acquireUserWriteLock(userId);
				const id = change.kind === "enable" ? change.draft.id : change.id;
				const previous = (yield* repository.rules(userId, id))[0]?.record;
				if ((previous?.revision ?? 0) !== change.revision) {
					return yield* stale();
				}
				const revision = change.revision + 1;
				if (change.kind === "enable") {
					const { draft, fingerprint } = change;
					if (previous && previous.state !== "paused" && previous.state !== "incomplete") {
						return yield* stale();
					}
					const { channel, preview: result } = yield* preview(user, draft, change.revision);
					if (
						!result.result.complete ||
						result.fingerprint !== fingerprint ||
						!(yield* repository.matchesDraft(userId, "owner", "rule", fingerprint))
					) {
						return yield* stale();
					}
					const nextCheck = DateTime.toDateUtc(DateTime.makeUnsafe(draft.dueAt));
					if (nextCheck <= (yield* DateTime.nowAsDate)) {
						return yield* unavailable();
					}
					const record: RuleRecord = {
						...draft,
						revision,
						total: null,
						outcome: null,
						state: "active",
						checkedAt: null,
						recipient: channel?.description ?? null,
					};
					yield* repository.saveRule({
						id,
						userId,
						record,
						nextCheck,
						channelUpdatedAt: channel?.updatedAt ?? null,
					});
				} else {
					if (!previous) {
						return yield* unavailable();
					}
					const uncertain =
						previous.state === "uncertain" ||
						(previous.state === "queued" && previous.outcome === "unknown");
					if (change.kind === "remove") {
						if (
							uncertain ||
							previous.state === "active" ||
							(previous.state === "queued" && !previous.outcome)
						) {
							return yield* stale();
						}
						yield* repository.removeRule(userId, id);
					} else {
						if (change.kind === "pause" ? previous.state !== "active" : !uncertain) {
							return yield* stale();
						}
						yield* repository.saveRule({
							id,
							userId,
							record: {
								...previous,
								revision,
								state: change.kind === "pause" ? "paused" : "reconciled",
							},
						});
					}
				}
				yield* publishDerivedDataUpdated(userId).pipe(
					Effect.provideService(DatabaseSession, database),
				);
				return { id };
			}),
		);
	return { changeRule, ruleLibrary, previewRule };
};
