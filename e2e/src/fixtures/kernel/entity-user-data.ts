import type { ContractPayload } from "@ryot-io/contract/client";

import type { Client } from "./auth";

type MergeEntityUserDataBody = Omit<
	ContractPayload<"entityUserData", "mergeEntityUserData">,
	"submittedAt" | "idempotencyKey"
>;

export const mergeEntityUserData = (client: Client, payload: MergeEntityUserDataBody) =>
	client.call((c) => c.entityUserData.mergeEntityUserData({ payload }));
