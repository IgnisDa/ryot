import { stringValue } from "@ryot-app/plugin-backend-sdk/wire";
import { DateTime, Option } from "@ryot-app/plugin-kit/effect";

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
