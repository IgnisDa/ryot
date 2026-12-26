import type { ApplicationDestination } from "@ryot-io/contract/modules/applications/schemas";
import type { SavedViewReference } from "@ryot-io/contract/modules/plugins/references";
import { EntityBrowserSavedViewSettings } from "@ryot-io/contract/modules/saved-views/schemas";
import { formatDisplayText } from "@ryot-io/i18n/format";
import type { Message } from "@ryot-io/i18n/message";
import type { Text } from "@ryot-io/i18n/text";
import type { PluginClientCatalog } from "@ryot-io/ryotql-recipes/plugin-client-catalog";
import type { LibrarySearchViewRecord } from "@ryot-io/ryotql-recipes/saved-view-records";
import { Result, Schema } from "effect";

import { savedViewHref } from "#/modules/plugins/catalog/location";

export type LibraryView = {
	readonly id: string;
	readonly href: string;
	readonly icon: string;
	readonly name: string;
	/** Whether the view can also look for items spelled much like a query. */
	readonly similar: boolean;
	readonly scope: readonly string[];
	readonly reference: SavedViewReference;
	readonly settings: EntityBrowserSavedViewSettings;
};

export const destinationScope = (key: string) => `destination:${key}`;
export const schemaScope = (owner: string, slug: string) => `schema:${owner}:${slug}`;
export const KERNEL_OWNER = "kernel";

type ScopeSources = {
	readonly plugins: PluginClientCatalog;
	readonly destinations: readonly ApplicationDestination[];
};

const libraryViewScope = (
	sources: ScopeSources,
	href: string,
	settings: EntityBrowserSavedViewSettings,
): readonly string[] => {
	const destination = sources.destinations.find(
		(candidate) => candidate.kind === "view" && candidate.href === href,
	);
	if (destination !== undefined) {
		return [destinationScope(destination.key)];
	}
	return settings.subject.schemas.map(({ slug, owner }) => {
		if (owner.kind === "kernel") {
			return schemaScope(KERNEL_OWNER, slug);
		}
		if (owner.kind === "package") {
			return schemaScope(owner.packageId, slug);
		}
		const plugin = sources.plugins.find(({ pluginId }) => pluginId === owner.pluginId);
		return schemaScope(plugin?.packageId ?? `plugin:${owner.pluginId}`, slug);
	});
};

export const libraryViews = (
	records: readonly LibrarySearchViewRecord[],
	t: (message: Message) => Text,
	sources: ScopeSources,
): readonly LibraryView[] =>
	records.flatMap((record): readonly LibraryView[] => {
		const settings = Schema.decodeUnknownResult(EntityBrowserSavedViewSettings)(record.settings);
		const href = savedViewHref(record.reference, record.packageId);
		if (
			Result.isFailure(settings) ||
			href === undefined ||
			settings.success.controls?.search === undefined
		) {
			return [];
		}
		return [
			{
				href,
				id: record.id,
				icon: record.icon,
				settings: settings.success,
				reference: record.reference,
				similar: record.findsSimilar,
				name: formatDisplayText(t, record.name),
				scope: libraryViewScope(sources, href, settings.success),
			},
		];
	});
