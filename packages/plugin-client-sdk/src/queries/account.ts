import { type Entitlement, isEntitled } from "@ryot-io/contract/schema/entitlement";

import { createRyotQuery } from "./definitions";
import { useRyotQuery } from "./hooks";

const accountQuery = createRyotQuery(({ client }) => client.account);

export const useUserPreferences = () => {
	const account = useRyotQuery(accountQuery);
	return { ...account, data: account.data?.preferences };
};

/** `granted` stays undefined until the account has loaded, so a person who has it never sees the offer. */
export const useEntitlement = (entitlement: Entitlement) => {
	const account = useRyotQuery(accountQuery);
	return {
		...account,
		data: account.data?.entitlements,
		granted: account.data && isEntitled(account.data.entitlements, entitlement),
	};
};
