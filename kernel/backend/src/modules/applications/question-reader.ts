import type { CurrentUserValue } from "@ryot-io/contract/auth-middleware";
import type { QuestionRun } from "@ryot-io/contract/modules/applications/questions";
import { Effect } from "effect";

import type { DatabaseSession } from "#platform/db/session";

import { answerQuestion, validQuestion } from "./questions";
import type { ApplicationsRepository } from "./repository";

export const questionReader = (
	database: DatabaseSession["Service"],
	repository: ApplicationsRepository["Service"],
) => {
	const readQuestions = Effect.fnUntraced(function* (
		user: Pick<CurrentUserValue, "id" | "preferences">,
		actor?: string,
	) {
		const data = yield* repository.loadLibrary(user.id);
		const grants = data.grants.filter(
			(g) => actor === undefined || (g.keyId === null ? "assistant" : "key:" + g.keyId) === actor,
		);
		const all = yield* repository.questionSources(user.id);
		const sources = all.flatMap((source) => {
			const grant = grants.find((g) => g.source === source.key);
			if (actor !== undefined && !grant) {
				return [];
			}
			return [
				{
					...source,
					fields: source.fields.filter(
						(f) => f.kind !== "photos" && (actor === undefined || grant?.fields.includes(f.id)),
					),
				},
			];
		});
		return { data, grants, sources };
	});
	const questionLibrary = Effect.fnUntraced(function* (
		user: Pick<CurrentUserValue, "id" | "preferences">,
	) {
		const { data, sources } = yield* readQuestions(user);
		const grants = data.grants.map(({ since: _since, ...grant }) => grant);
		return { grants, sources, saved: data.saved, revision: data.revision };
	});
	const questionSources = Effect.fnUntraced(function* (
		user: Pick<CurrentUserValue, "id" | "preferences">,
		actor: string,
	) {
		const { sources } = yield* readQuestions(user, actor);
		return { sources };
	});
	const runQuestionWithin = (
		user: Pick<CurrentUserValue, "id" | "preferences">,
		input: typeof QuestionRun.Type,
		actor?: string,
	) =>
		Effect.gen(function* () {
			const { grants, sources } = yield* readQuestions(user, actor);
			const q = input.question;
			if (!validQuestion(sources, q)) {
				return {
					rows: [],
					total: 0,
					complete: false,
					nextOffset: null,
					zone: user.preferences.reportingTimeZone,
				};
			}
			const load = (source: string, fields: (string | undefined)[]) => {
				const grant = grants.find((g) => g.source === source);
				if (actor !== undefined && !grant) {
					return Effect.succeed([]);
				}
				return repository.questionFacts(
					user.id,
					source,
					fields.filter((f) => f !== undefined),
					actor === undefined ? undefined : grant,
				);
			};
			const primary = yield* load(q.source, [q.filter?.field, q.measure?.field, q.location]);
			const related = q.related ? yield* load(q.related.source, [q.related.field]) : [];
			return answerQuestion(
				input,
				user.preferences,
				primary,
				related,
				sources.some((s) => s.key === q.related?.source && s.role === "session"),
			);
		});
	const runQuestion = (...args: Parameters<typeof runQuestionWithin>) =>
		database.transaction(runQuestionWithin(...args));
	return { runQuestion, readQuestions, questionLibrary, questionSources, runQuestionWithin };
};
