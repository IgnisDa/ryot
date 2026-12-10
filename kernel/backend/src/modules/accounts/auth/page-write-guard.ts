import type { PageWriteAuthority } from "@ryot-io/contract/modules/pages/identity";
import type { UserId } from "@ryot-io/contract/schema/brands";
import { Context, type Effect } from "effect";

export class PageWriteGuard extends Context.Service<
	PageWriteGuard,
	{ readonly allows: (userId: UserId, authority: PageWriteAuthority) => Effect.Effect<boolean> }
>()("@ryot-io/kernel-backend/modules/accounts/auth/page-write-guard/PageWriteGuard") {}
