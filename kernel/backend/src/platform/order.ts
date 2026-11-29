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
	return left < right ? -1 : 1;
};
