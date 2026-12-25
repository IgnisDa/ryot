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

export const TRACKERS_HREF = "/trackers";

export type NavigationItem = Pick<
	ApplicationDestination,
	"key" | "href" | "icon" | "name" | "plugin" | "packageId"
>;

export type NavigationGroup = {
	/** The plugin the pages belong to, or null for pages of no plugin. */
	readonly key: null | string;
	readonly more: readonly NavigationItem[];
	readonly items: readonly NavigationItem[];
	readonly name: null | NavigationItem["name"];
};

/** The pages under the plugin they come from, in the order each first appears. */
export const navigationGroups = (items: readonly NavigationItem[]): readonly NavigationGroup[] =>
	[...new Set(items.map(({ plugin, packageId }) => (plugin ? packageId : null)))].map((key) => {
		const members = items.filter(({ plugin, packageId }) => (plugin ? packageId : null) === key);
		const more = members.filter(({ plugin }) => plugin?.secondary === true);
		const folds = more.length > 1 && more.length < members.length;
		return {
			key,
			more: folds ? more : [],
			name: members[0]?.plugin?.name ?? null,
			items: folds ? members.filter((item) => !more.includes(item)) : members,
		};
	});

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

export const navigationItems = (
	arrangement: Pick<Arrangement, "active" | "catalog">,
): readonly NavigationItem[] =>
	arrangedDestinations(arrangement).flatMap(({ destination }) =>
		destination === null ? [] : [destination],
	);

const PHONE_BAR_DESTINATIONS = 2;

export const phoneDestinations = (items: readonly NavigationItem[]) =>
	items.slice(0, PHONE_BAR_DESTINATIONS);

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
	return path === HOME_HREF || destinations.some(({ href }) => routePath(href) === path);
};
