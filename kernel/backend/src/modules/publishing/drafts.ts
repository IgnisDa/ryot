import { ShareRequest } from "@ryot-io/contract/modules/publishing/schemas";
import type { UserId } from "@ryot-io/contract/schema/brands";
import { strictStruct } from "@ryot-io/contract/schema/utils";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { encodeJsonOrDie } from "@ryot-io/ts-utils/json";
import { Effect, Schema } from "effect";

import { DefinitionCatalog } from "#modules/definitions/catalog";
import { AccountAdmission } from "#modules/mutations/account-admission";
import { AppConfig } from "#platform/config/service";
import { DatabaseSession } from "#platform/db/session";
import { EntitlementService } from "#platform/entitlements";
import { generateOpaqueTicket } from "#platform/http/opaque-tickets";

import { PublishingRepository } from "./repository";

export const PageDraft = strictStruct({
	intro: ShareRequest.fields.intro,
	source: ShareRequest.fields.source,
	layout: ShareRequest.fields.layout,
	filter: ShareRequest.fields.filter,
	sections: ShareRequest.fields.sections,
	title: Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(180)),
});

export const makePublishingDrafts = Effect.gen(function* () {
	const db = yield* DatabaseSession;
	const admission = yield* AccountAdmission.make;
	const catalog = yield* DefinitionCatalog;
	const repo = yield* PublishingRepository.make;
	const config = yield* AppConfig;
	const entitlement = yield* EntitlementService;
	const sources = Effect.fn("PublishingDrafts.sources")(function* (owner: UserId) {
		const available = [];
		const datasets = [];
		if (!config.server.disablePublications) {
			const { plugins } = yield* catalog.forUser(owner);
			for (const plugin of plugins) {
				if (!plugin.isDefinitionEffective || plugin.health !== "ready") {
					continue;
				}
				const revision = yield* catalog.revision(plugin.activeRevisionId);
				if (plugin.isExecutable) {
					for (const [query, definition] of Object.entries(revision.sections.queries ?? {})) {
						if (definition.kind === "document" && definition.publishing) {
							datasets.push({
								query,
								scope: plugin.scope,
								title: definition.title,
								packageId: plugin.packageId,
							});
						}
					}
				}
				for (const [entity, definition] of Object.entries(
					revision.sections.client?.entities ?? {},
				)) {
					const fields = definition.presentation?.publishing;
					if (fields) {
						available.push({
							entity,
							packageId: plugin.packageId,
							images: Boolean(fields.image),
							details: Boolean(fields.detail),
						});
					}
				}
			}
		}
		return { datasets, available };
	});
	const create = Effect.fn("PublishingDrafts.create")(function* (
		owner: UserId,
		key: string,
		draft: typeof PageDraft.Type,
	) {
		const error = {
			message:
				"Could not create a private draft. Check whether sharing is available and the source already has a page.",
		};
		if (
			draft.source.kind === "entry" ||
			draft.sections?.some(
				(part) =>
					part.automatic === true ||
					part.plot !== undefined ||
					part.record !== undefined ||
					part.source?.kind === "entry" ||
					part.source?.kind === "page",
			) ||
			config.server.disablePublications ||
			!(yield* entitlement.has("pro"))
		) {
			return yield* Effect.fail(error);
		}
		const evidence = sha256Hex(yield* encodeJsonOrDie([owner, key, draft]));
		return yield* db
			.transaction(
				Effect.gen(function* () {
					yield* db.acquireUserWriteLock(owner);
					yield* admission.admitAccount(owner);
					const current = yield* repo.bySource(owner, draft.source);
					if (current) {
						if (
							!current.edition ||
							(yield* repo.prepared(owner, current.edition))?.e.evidence !== evidence
						) {
							return yield* Effect.fail(error);
						}
					} else {
						yield* repo.createPrivate(owner, {
							count: 0,
							evidence,
							title: draft.title,
							id: generateOpaqueTicket(),
							pageId: generateOpaqueTicket(),
							request: {
								...draft,
								images: false,
								details: false,
								sections: draft.sections?.map((part) => ({
									...part,
									images: false,
									details: false,
								})),
							},
						});
					}
					return { saved: true };
				}),
			)
			.pipe(Effect.mapError(() => error));
	});
	return { create, sources };
});
