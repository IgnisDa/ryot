import type {
	ApplicationArrangement,
	ApplicationDestination,
} from "@ryot-io/contract/modules/applications/schemas";

export type ArrangedDestination = {
	readonly key: string;
	readonly destination: null | ApplicationDestination;
};

type Arrangement = typeof ApplicationArrangement.Type;

export const HOME_HREF = "/home";

export const HISTORY_HREF = "/history";

export const QUESTIONS_HREF = "/questions";

export const CALENDAR_HREF = "/v/k/calendar";

export const arrangedDestinations = (
	arrangement: Pick<Arrangement, "active" | "catalog">,
	keys: readonly string[] = arrangement.active,
): readonly ArrangedDestination[] => {
	const byKey = new Map(arrangement.catalog.map((destination) => [destination.key, destination]));
	return keys.map((key) => ({ key, destination: byKey.get(key) ?? null }));
};

const routePath = (href: string) => {
	const path = href.split(/[?#]/, 1)[0] ?? href;
	return path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
};

export const isCalendarDestination = (destination: ApplicationDestination) =>
	routePath(destination.href) === CALENDAR_HREF;

export const shownDestinations = (arrangement: Pick<Arrangement, "active" | "catalog">) =>
	arrangedDestinations(arrangement).flatMap(({ destination }) =>
		destination === null || isCalendarDestination(destination) ? [] : [destination],
	);

export const activeDestinationKey = (
	destinations: readonly ApplicationDestination[],
	pathname: string,
) => {
	const path = routePath(pathname);
	let nearest: undefined | { readonly key: string; readonly length: number };
	for (const destination of destinations) {
		const href = routePath(destination.href);
		if (href === path) {
			return destination.key;
		}
		if (path.startsWith(`${href}/`) && (nearest === undefined || href.length > nearest.length)) {
			nearest = { length: href.length, key: destination.key };
		}
	}
	return nearest?.key ?? null;
};

export const isDestinationRoot = (
	destinations: readonly ApplicationDestination[],
	pathname: string,
) => {
	const path = routePath(pathname);
	return (
		path === HOME_HREF ||
		path === HISTORY_HREF ||
		destinations.some(({ href }) => routePath(href) === path)
	);
};
