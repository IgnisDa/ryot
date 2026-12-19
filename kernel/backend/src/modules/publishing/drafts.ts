import type { CurrentUserValue } from "@ryot-io/contract/auth-middleware";
import { PageDraft, SavePage } from "@ryot-io/contract/modules/publishing/schemas";
import type { UserId } from "@ryot-io/contract/schema/brands";
import { strictStruct } from "@ryot-io/contract/schema/utils";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { Effect } from "effect";

import { AccountAdmission } from "#modules/mutations/account-admission";
import { AppConfig } from "#platform/config/service";
import { DatabaseSession } from "#platform/db/session";
import { EntitlementService } from "#platform/entitlements";
import { generateOpaqueTicket } from "#platform/http/opaque-tickets";
import { MessageRegistry } from "#platform/messages";

import { sharingError, unavailable } from "./errors";
import { PublishingRepository } from "./repository";
import { PageResolver } from "./resolve";
import { PageSources } from "./sources";

/** Saves a page without changing what visitors see. */
export const makeDraftWriter = Effect.gen(function* () {
	const db = yield* DatabaseSession;
	const repo = yield* PublishingRepository.make;
	const admission = yield* AccountAdmission.make;
	return Effect.fn("PublishingDrafts.save")(function* (
		owner: UserId,
		{ page, draft }: typeof SavePage.Type,
		newId: string = generateOpaqueTicket(),
	) {
		return yield* db.transaction(
			Effect.gen(function* () {
				yield* db.acquireUserWriteLock(owner);
				yield* admission.admitAccount(owner);
				const existing = yield* repo.find(owner, page?.id ?? newId);
				if (!page) {
					if (!existing) {
						yield* repo.create(owner, newId, draft);
					}
					return { page: newId, revision: existing?.revision ?? 0 };
				}
				if (!existing) {
					return yield* unavailable();
				}
				const revision = yield* repo.save(owner, page.id, page.revision, draft);
				return revision === null ? yield* sharingError("stale") : { revision, page: page.id };
			}),
		);
	});
});

export const AgentDraft = strictStruct({ draft: PageDraft, page: SavePage.fields.page });

/** Lets an agent prepare a page. Only the owner can publish it or choose who sees it. */
export const makeAgentDrafts = Effect.gen(function* () {
	const config = yield* AppConfig;
	const save = yield* makeDraftWriter;
	const messages = yield* MessageRegistry;
	const resolver = yield* PageResolver.make;
	const entitlements = yield* EntitlementService;
	const catalog = yield* PageSources.make.pipe(Effect.provideService(PageResolver, resolver));

	const failure = (error: unknown) =>
		Effect.flatMap(messages.errorForModel(error), (message) => Effect.fail({ message }));
	const admit = Effect.gen(function* () {
		if (config.server.disablePublications) {
			return yield* sharingError("disabled");
		}
		return yield* (yield* entitlements.has("pro")) ? Effect.void : Effect.fail(sharingError("pro"));
	});

	const sources = Effect.fn("AgentDrafts.sources")(function* (user: CurrentUserValue) {
		yield* admit;
		return yield* messages.valueForModel(yield* catalog.sources({ user, auth: undefined }));
	}, Effect.catch(failure));

	const write = Effect.fn("AgentDrafts.write")(function* (
		user: CurrentUserValue,
		key: string,
		input: typeof AgentDraft.Type,
	) {
		yield* admit;
		const sections = yield* resolver.resolve({ user, auth: undefined }, input.draft.sections, {
			describe: true,
		});
		const saved = yield* save(user.id, input, sha256Hex(stableStringify([user.id, key])));
		return yield* messages.valueForModel({
			...saved,
			path: `/shared-pages/${saved.page}`,
			sections: sections.map(({ preview: { id, state, total, fields } }) => ({
				id,
				state,
				total,
				fields: fields.filter(({ filled }) => filled),
			})),
		});
	}, Effect.catch(failure));

	return { write, sources };
});
