import type { ApplicationDestination } from "@ryot-io/contract/modules/applications/schemas";

import { isCalendarDestination } from "#/modules/shell/destinations";

export const moveKey = (keys: readonly string[], fromIndex: number, toIndex: number) => {
	if (fromIndex === toIndex || toIndex < 0 || toIndex >= keys.length) {
		return keys;
	}
	const next = [...keys];
	next.splice(toIndex, 0, ...next.splice(fromIndex, 1));
	return next;
};

export const removeKey = (keys: readonly string[], key: string) =>
	keys.filter((candidate) => candidate !== key);

export const addKey = (keys: readonly string[], key: string) =>
	keys.includes(key) ? keys : [...keys, key];

export const sameKeys = (left: readonly string[], right: readonly string[]) =>
	left.length === right.length && left.every((key, index) => key === right[index]);

export const addableDestinations = (
	catalog: readonly ApplicationDestination[],
	keys: readonly string[],
) => {
	const shown = new Set(keys);
	return catalog.filter(
		(destination) => !shown.has(destination.key) && !isCalendarDestination(destination),
	);
};

export const groupByTracker = (destinations: readonly ApplicationDestination[]) => ({
	others: destinations.filter((destination) => destination.tracker === undefined),
	trackers: destinations.filter((destination) => destination.tracker !== undefined),
});
