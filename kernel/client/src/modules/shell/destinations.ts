import type {
	ApplicationArrangement,
	ApplicationDestination,
} from "@ryot-io/contract/modules/applications/schemas";
import { kernelMessage } from "@ryot-io/kernel-messages/message";

export type ArrangedDestination = {
	readonly key: string;
	readonly destination: null | ApplicationDestination;
};

type Arrangement = typeof ApplicationArrangement.Type;

export const HOME_HREF = "/home";

export const HISTORY_HREF = "/history";

export const QUESTIONS_HREF = "/questions";

export const CALENDAR_HREF = "/v/k/calendar";

export const TRACKERS_HREF = "/trackers";

export type NavigationItem = Pick<ApplicationDestination, "key" | "href" | "icon" | "name">;

export type ShellNavigation = {
	readonly more: readonly NavigationItem[];
	readonly pages: readonly NavigationItem[];
	readonly primary: readonly NavigationItem[];
};

const trackersItem: NavigationItem = {
	key: TRACKERS_HREF,
	href: TRACKERS_HREF,
	icon: "clipboard-list",
	name: kernelMessage("client.trackers.title"),
};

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

export const shellNavigation = (
	arrangement: Pick<Arrangement, "active" | "catalog" | "guidedNavigation">,
): ShellNavigation => {
	const shown = shownDestinations(arrangement);
	if (arrangement.guidedNavigation !== true) {
		return { more: [], primary: [], pages: shown };
	}
	const overviews = arrangement.catalog.filter(({ kind }) => kind === "overview");
	const covered = new Set(overviews.map(({ installationId }) => installationId));
	const pages: NavigationItem[] = [];
	const more: NavigationItem[] = [];
	for (const destination of shown) {
		if (destination.kind === "overview") {
			continue;
		}
		if (destination.installationId !== null && covered.has(destination.installationId)) {
			more.push(destination);
		} else {
			pages.push(destination);
		}
	}
	return {
		more,
		pages: [...pages, trackersItem],
		primary: [...overviews, ...arrangement.catalog.filter(isCalendarDestination)],
	};
};

const PHONE_BAR_DESTINATIONS = 3;

export const phoneDestinations = (navigation: ShellNavigation) =>
	[...navigation.primary, ...navigation.pages].slice(0, PHONE_BAR_DESTINATIONS);

export const navigationItems = (navigation: ShellNavigation) => [
	...navigation.primary,
	...navigation.pages,
	...navigation.more,
];

export const activeDestinationKey = (
	destinations: readonly Pick<NavigationItem, "key" | "href">[],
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
	destinations: readonly Pick<NavigationItem, "href">[],
	pathname: string,
) => {
	const path = routePath(pathname);
	return (
		path === HOME_HREF ||
		path === HISTORY_HREF ||
		destinations.some(({ href }) => routePath(href) === path)
	);
};
