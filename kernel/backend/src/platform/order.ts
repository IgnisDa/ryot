import { compareCodeUnits } from "@ryot-io/ts-utils/order";

export const compareNullableText = (left: null | string, right: null | string) => {
	if (left === right) {
		return 0;
	}
	if (left === null) {
		return 1;
	}
	if (right === null) {
		return -1;
	}
	return compareCodeUnits(left, right);
};
