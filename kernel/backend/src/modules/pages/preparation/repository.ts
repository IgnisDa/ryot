import type {
	ClientPageCompositionIdentity,
	ClientPageCompositionManifest,
} from "@ryot-app/contract/modules/pages/schemas";
import type { SavedViewReference } from "@ryot-app/contract/modules/plugins/references";
import { SavedViewId, type UserId } from "@ryot-app/contract/schema/brands";
import { jsonValueEquals } from "@ryot-app/ts-utils/json";
import { and, eq } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";

import { PageAuthoringRepository } from "#modules/pages/authoring/repository";
import { SavedViewsRepository } from "#modules/saved-views/repository";
import { DatabaseSession } from "#platform/db/session";
import * as schema from "#schema/tables/combined";

export class PagesRepository extends Context.Service<PagesRepository>()(
	"@ryot-app/kernel-backend/modules/pages/preparation/repository/PagesRepository",
	{
		make: Effect.gen(function* () {
			const session = yield* DatabaseSession;
			const savedViews = yield* SavedViewsRepository;
			const pages = yield* PageAuthoringRepository;
			const findHomeSavedView = Effect.fn("PagesRepository.findHomeSavedView")(function* (
				userId: UserId,
				pluginId: string,
			) {
				const [row] = yield* session.run((db) =>
					db
						.select({ reference: schema.pluginInstallation.homeSavedView })
						.from(schema.pluginInstallation)
						.where(
							and(
								eq(schema.pluginInstallation.userId, userId),
								eq(schema.pluginInstallation.pluginId, pluginId),
							),
						)
						.limit(1),
				);
				return row?.reference ?? null;
			});
			const findPreparedTarget = Effect.fn("PagesRepository.findPreparedTarget")(function* (
				userId: UserId,
				reference: SavedViewReference,
			) {
				const row = yield* savedViews.findByReference(userId, reference);
				return row ? { view: row, viewId: SavedViewId.make(row.id) } : null;
			});

			const findComposition = Effect.fn("PagesRepository.findComposition")(function* (
				compositionKey: string,
			) {
				const [row] = yield* session.run((db) =>
					db
						.select()
						.from(schema.clientPageComposition)
						.where(eq(schema.clientPageComposition.compositionKey, compositionKey))
						.limit(1),
				);
				return row ?? null;
			});

			const createComposition = Effect.fn("PagesRepository.createComposition")(function* (input: {
				readonly compositionKey: string;
				readonly compositionHash: string;
				readonly identity: ClientPageCompositionIdentity;
				readonly manifest: ClientPageCompositionManifest;
			}) {
				const [row] = yield* session.run((db) =>
					db
						.insert(schema.clientPageComposition)
						.values(input)
						.onConflictDoNothing()
						.returning({ compositionKey: schema.clientPageComposition.compositionKey }),
				);
				const existing = row ? null : yield* findComposition(input.compositionKey);
				if (
					!row &&
					(!existing ||
						existing.compositionHash !== input.compositionHash ||
						!jsonValueEquals(existing.identity, input.identity) ||
						!jsonValueEquals(existing.manifest, input.manifest))
				) {
					return yield* Effect.die(new Error("Conflicting immutable client page composition"));
				}
				return row?.compositionKey ?? existing?.compositionKey ?? input.compositionKey;
			});
			return {
				findComposition,
				createComposition,
				findHomeSavedView,
				findPreparedTarget,
				findPage: pages.find,
				findCompiledDraft: pages.findCompiledDraft,
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(Layer.merge(SavedViewsRepository.layer, PageAuthoringRepository.layer)),
	);
}
