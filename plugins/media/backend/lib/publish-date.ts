import { stringValue } from "@ryot-io/plugin-backend-sdk/wire";
import { DateTime, Option } from "@ryot-io/plugin-kit/effect";

export const parsePublishYear = (date: unknown) => {
	const value = stringValue(date);
	if (!value) {
		return null;
	}
	const parsed = DateTime.make(value);
	if (Option.isNone(parsed)) {
		return null;
	}
	const year = DateTime.getPartUtc(parsed.value, "year");
	return year > 0 ? year : null;
};

/** The calendar day of a release, or null when the source knows only its month or year. */
export const parsePublishDate = (date: unknown) => {
	const value = stringValue(date);
	return value !== null && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
};
