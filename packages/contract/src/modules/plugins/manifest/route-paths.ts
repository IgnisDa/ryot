import { compareCodeUnits } from "@ryot-io/ts-utils/order";

export const comparePluginRoutePaths = (left: string, right: string) => {
	const leftSegments = left.split("/");
	const rightSegments = right.split("/");
	for (let index = 0; index < Math.max(leftSegments.length, rightSegments.length); index += 1) {
		const leftSegment = leftSegments[index] ?? "";
		const rightSegment = rightSegments[index] ?? "";
		const dynamicOrder = Number(leftSegment.startsWith("$")) - Number(rightSegment.startsWith("$"));
		if (dynamicOrder !== 0) {
			return dynamicOrder;
		}
		const segmentOrder = compareCodeUnits(leftSegment, rightSegment);
		if (segmentOrder !== 0) {
			return segmentOrder;
		}
	}
	return compareCodeUnits(left, right);
};
