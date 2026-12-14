import type { ContractPayload } from "@ryot-io/contract/client";
import { EntityId } from "@ryot-io/contract/schema/brands";

import type { Client } from "./auth";

type MergeEntityUserDataBody = Omit<
	ContractPayload<"entityUserData", "mergeEntityUserData">,
	"submittedAt" | "idempotencyKey"
>;

export const mergeEntityUserData = (client: Client, payload: MergeEntityUserDataBody) =>
	client.call((c) => c.entityUserData.mergeEntityUserData({ payload }));

export const clearEntityUserData = (client: Client, entityId: string) =>
	client.call((c) =>
		c.entityUserData.clearEntityUserData({ params: { entityId: EntityId.make(entityId) } }),
	);
