import type { ChangeEvent } from "react";

/**
 * Writes a typed decimal comma as the point the value is read with, since some phone keyboards offer
 * only a comma. Text that holds both is left as typed, for the field to reject.
 */
export const acceptDecimalComma = (event: ChangeEvent<HTMLInputElement>) => {
	const input = event.currentTarget;
	if (/^[^.,]*,[^.,]*$/.test(input.value)) {
		const caret = input.selectionStart;
		input.value = input.value.replace(",", ".");
		input.setSelectionRange(caret, caret);
	}
};
