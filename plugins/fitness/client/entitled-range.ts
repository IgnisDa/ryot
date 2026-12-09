import { isEntitlementRequired } from "@ryot-io/plugin-client-sdk";
import { reportingRangeOptions } from "@ryot-io/plugin-client-sdk/plugin";
import { type Text, useEntitlement, useT } from "@ryot-io/plugin-client-sdk/react";
import { isEntitled, type ReportingRange, reportingRangeValue } from "@ryot-io/plugin-kit/schema";
import { entitlementActionLabel } from "@ryot-io/plugin-ui-sdk";
import { useEffect, useState } from "react";

const rangeEntitlement = (range: ReportingRange) =>
	reportingRangeOptions.find(({ value }) => value === reportingRangeValue(range))?.entitlement;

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
	const [selected, select] = useState(() =>
		entitled(input.preferred) ? input.preferred : input.free,
	);
	return {
		select,
		range: entitled(selected) ? selected : input.free,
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

export const useEntitlementRecheck = (error: null | Error) => {
	const { refetch } = useEntitlement("pro");
	const lost = isEntitlementRequired(error);
	useEffect(() => {
		if (lost) {
			refetch();
		}
	}, [lost, refetch]);
};
