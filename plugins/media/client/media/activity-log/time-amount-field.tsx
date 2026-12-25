import type { Text } from "@ryot-io/plugin-client-sdk/react";
import { DurationField, durationDraft, parseDuration } from "@ryot-io/plugin-ui-sdk";
import { useState } from "react";

const INVALID = "invalid";

/** An amount counted in minutes, entered as hours and minutes the way players show it. */
export function TimeAmountField(props: {
	readonly label: Text;
	readonly amount: string;
	readonly hideLabel?: true;
	readonly autoFocus?: boolean;
	readonly hint?: Text | undefined;
	readonly error: string | undefined;
	readonly onChange: (amount: string) => void;
}) {
	const { amount, onChange, ...field } = props;
	const [state, setState] = useState(() => ({ amount, draft: draftOf(amount) }));
	const draft = state.amount === amount ? state.draft : draftOf(amount);
	return (
		<DurationField
			{...field}
			value={draft}
			onChange={(next) => {
				const minutes = parseDuration(next);
				let value = minutes === undefined ? "" : String(minutes);
				if (minutes === null) {
					value = INVALID;
				}
				setState({ draft: next, amount: value });
				onChange(value);
			}}
		/>
	);
}

const draftOf = (amount: string) => {
	const minutes = amount.trim() === "" ? Number.NaN : Number(amount);
	return durationDraft(Number.isFinite(minutes) ? minutes : undefined);
};
