import {
	type EntitySchemaReference,
	sameDeclaration,
} from "@ryot-io/contract/modules/plugins/references";
import { EntityId } from "@ryot-io/contract/schema/brands";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import { useRyot, useRyotQuery, useRyotSchedule } from "@ryot-io/plugin-client-sdk/react";
import { displayValueText } from "@ryot-io/plugin-ui-sdk/table";
import { savedViewRecordsRecipe } from "@ryot-io/ryotql-recipes/saved-view-records";
import type { LibrarySearchHit } from "@ryot-io/ryotql-recipes/saved-views";
import { Effect, Result } from "effect";
import { useEffect, useMemo, useState } from "react";

import { defineKernelQuery, type KernelOperationContext } from "#/host-services";
import { arrangementQuery } from "#/modules/applications/service";
import {
	type LibraryCommit,
	type LibraryView,
	libraryViews,
	rankedHits,
	runLibrarySearch,
} from "#/modules/command-center/model";
import { usePluginCatalog } from "#/modules/plugins/catalog/provider";

const SAVED_VIEW_LIMIT = 100;

const viewsQuery = defineKernelQuery(({ client }: KernelOperationContext<undefined>) =>
	client.data
		.query(
			savedViewRecordsRecipe,
			{ includeHidden: true },
			{ pages: { savedViews: { limit: SAVED_VIEW_LIMIT } } },
		)
		.pipe(Effect.map(({ items }) => items)),
);

export type LibraryItem = Pick<LibrarySearchHit, "name" | "image"> & {
	readonly icon: string;
	readonly type: string;
	readonly hasArt: boolean;
	readonly entityId: EntityId;
	readonly detail: string | undefined;
};

const searchesTitles = (view: LibraryView, schema: undefined | EntitySchemaReference) =>
	view.settings.subject.schemas.every(
		(subject) =>
			subject.owner.kind === "plugin" &&
			(schema === undefined ||
				sameDeclaration({ slug: subject.slug, owner: subject.owner }, schema)),
	);

/** The person's own titles matching a query, of one schema or of every plugin's. */
export function useLibrarySearch(input: {
	readonly query: string;
	readonly enabled: boolean;
	readonly schema?: undefined | EntitySchemaReference;
}) {
	const t = useT();
	const ryot = useRyot();
	const formatters = useFormatters();
	const schedule = useRyotSchedule();
	const { catalog } = usePluginCatalog();
	const arrangement = useRyotQuery(arrangementQuery);
	const records = useRyotQuery(viewsQuery, undefined, { refreshOnMutation: false });
	const [commit, setCommit] = useState<LibraryCommit>();
	const { schema, enabled } = input;
	const query = input.query.trim();
	const views = useMemo(
		() =>
			arrangement.data === undefined || records.data === undefined
				? undefined
				: libraryViews(records.data, t, {
						plugins: catalog,
						destinations: arrangement.data.catalog,
					}).filter((view) => searchesTitles(view, schema)),
		[arrangement.data, records.data, catalog, schema, t],
	);
	useEffect(() => {
		if (!enabled || views === undefined) {
			return undefined;
		}
		return schedule.run(
			runLibrarySearch({
				query,
				views,
				onCommit: setCommit,
				searchRecords: Effect.succeed([]),
				execute: (request) => ryot.data.execute(request, Result.succeed),
			}),
			() => undefined,
		);
	}, [enabled, query, ryot, schedule, views]);
	const current = commit?.query === query ? commit : undefined;
	const items = useMemo((): readonly LibraryItem[] => {
		const found = (current?.outcomes ?? []).flatMap(({ view, outcome }) =>
			Result.isSuccess(outcome) ? [{ view, result: outcome.success }] : [],
		);
		const byId = new Map<string, LibraryItem>();
		for (const { hit, view } of rankedHits(found, query)) {
			if (!byId.has(hit.entityId)) {
				const detail = hit.subtitle === null ? "" : displayValueText(t, formatters, hit.subtitle);
				byId.set(hit.entityId, {
					name: hit.name,
					icon: view.icon,
					type: view.name,
					image: hit.image,
					entityId: EntityId.make(hit.entityId),
					detail: detail === "" ? undefined : detail,
					hasArt: view.settings.summary.image !== null,
				});
			}
		}
		return [...byId.values()];
	}, [current, formatters, query, t]);
	return {
		items,
		pending: enabled && current?.complete !== true,
		failed: arrangement.isError || records.isError,
		retry: () => {
			arrangement.refetch();
			records.refetch();
		},
	};
}
