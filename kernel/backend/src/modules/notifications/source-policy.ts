import type { DbError } from "@ryot-io/contract/errors";
import type { UserId } from "@ryot-io/contract/schema/brands";
import { Context, type Effect } from "effect";

export class NotificationSourcePolicy extends Context.Service<
	NotificationSourcePolicy,
	{
		readonly authorize: (input: {
			runId: null | string;
			accountUserId: UserId;
		}) => Effect.Effect<boolean, DbError>;
	}
>()("@ryot-io/kernel-backend/modules/notifications/source-policy/NotificationSourcePolicy") {}
