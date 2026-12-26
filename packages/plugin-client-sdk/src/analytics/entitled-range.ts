import {
	type ReportingRange,
	reportingRangeEntitlement,
	reportingRangeValue,
} from "@ryot-io/contract/modules/analytics/reporting";
import { isEntitled } from "@ryot-io/contract/schema/entitlement";
import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { entitlementActionLabel } from "@ryot-io/plugin-ui-sdk";
import { useEffect, useState } from "react";

import { isEntitlementRequired } from "../client/errors";
import { useEntitlement } from "../queries/account";

const rangeEntitlement = (range: ReportingRange) =>
	reportingRangeEntitlement(reportingRangeValue(range));

/** The time range a page shows, with the ranges the person's plan does not include turned off. */
export const useEntitledRange = <Key extends string>(input: {
	readonly free: Key;
	readonly preferred: Key;
	readonly keys: readonly Key[];
	readonly label: (key: Key) => Text;
	readonly rangeOf: (key: Key) => ReportingRange;
}) => {
	const t = useT();
	const entitlements = useEntitlement("pro").data ?? [];
	const entitled = (key: Key) => isEntitled(entitlements, rangeEntitlement(input.rangeOf(key)));
	const [selected, select] = useState<Key | null>(null);
	const wanted = selected ?? input.preferred;
	return {
		select,
		range: entitled(wanted) ? wanted : input.free,
		options: input.keys.map((key) => {
			const entitlement = rangeEntitlement(input.rangeOf(key));
			const granted = isEntitled(entitlements, entitlement);
			const label =
				entitlement === undefined
					? input.label(key)
					: entitlementActionLabel(t, input.label(key), entitlement, granted);
			return { label, value: key, content: label, disabled: !granted };
		}),
	};
};

/** Reads the plan again when a query was refused because it changed. */
export const useEntitlementRecheck = (error: null | Error) => {
	const { refetch } = useEntitlement("pro");
	const lost = isEntitlementRequired(error);
	useEffect(() => {
		if (lost) {
			refetch();
		}
	}, [lost, refetch]);
};
