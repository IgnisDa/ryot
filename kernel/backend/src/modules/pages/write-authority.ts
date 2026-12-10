import type { PageWriteAuthority } from "@ryot-io/contract/modules/pages/identity";
import type { UserId } from "@ryot-io/contract/schema/brands";
import { Context, Effect, Layer } from "effect";

import { PageWriteGuard } from "#modules/accounts/auth/page-write-guard";

import { PageAuthoringRepository } from "./authoring/repository";

export class PageWriteAuthorization extends Context.Service<PageWriteAuthorization>()(
	"@ryot-io/kernel-backend/modules/pages/write-authority/PageWriteAuthorization",
	{
		make: Effect.gen(function* () {
			const pages = yield* PageAuthoringRepository.make;
			const current = Effect.fn("PageWriteAuthorization.current")(function* (
				userId: UserId,
				authority: PageWriteAuthority,
				lock = false,
			) {
				const page = yield* lock
					? pages.lock(userId, authority.pageId)
					: pages.find(userId, authority.pageId);
				return (
					page !== null &&
					page.writeAccess &&
					page.publishedDefinition !== null &&
					page.publishedRevision === authority.revision &&
					page.publishedDefinitionHash === authority.definitionHash &&
					page.authorityRevision === authority.authorityRevision
				);
			});
			return { current };
		}),
	},
) {}

export const PageWriteGuardLive = Layer.effect(
	PageWriteGuard,
	Effect.map(PageWriteAuthorization.make, (authorization) => ({
		allows: (userId: UserId, authority: PageWriteAuthority) =>
			authorization.current(userId, authority).pipe(Effect.orDie),
	})),
);
