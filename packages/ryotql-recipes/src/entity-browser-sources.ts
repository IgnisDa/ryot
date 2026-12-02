import type { QueryOwnerReference } from "@ryot-app/contract/modules/plugins/references";
import type {
	OrderBy,
	ScalarExpression,
	TableReference,
} from "@ryot-app/contract/modules/ryotql/authored";
import type { SavedViewDisplayKind } from "@ryot-app/contract/modules/saved-views/schemas";
import { and, column, contains, document } from "@ryot-app/ryotql";
import { filter, parameters, sort } from "@ryot-app/ryotql/authoring";
import type { RowsQuery } from "@ryot-app/ryotql/filters";

import { librarySearchQuery } from "./library-search";

export const entityBrowserDataSources = <Text>(input: {
	readonly source: RowsQuery;
	readonly searchLabel: Text;
	readonly entity: TableReference;
	readonly orderBy: readonly OrderBy[];
	readonly image?: undefined | ScalarExpression;
	readonly schema: { readonly slug: string; readonly owner: QueryOwnerReference };
	readonly subtitle?:
		| undefined
		| { readonly expression: ScalarExpression; readonly displayKind: SavedViewDisplayKind };
}) => {
	const args = parameters({
		fields: {
			search: {
				type: "string",
				defaultValue: "",
				label: input.searchLabel,
				description: "Search library entries",
			},
		},
	});
	const browse = {
		kind: "browse" as const,
		alias: input.entity.alias,
		schemas: [input.schema] as const,
	};
	return {
		parameters: args.schema,
		controls: { sort: browse, filter: browse },
		...document({
			savedView: {
				...input.source,
				output: { ...input.source.output, orderBy: sort(input.orderBy) },
				where: and(
					input.source.where ?? and(),
					contains(column(input.entity, "name"), args.value("search")),
					filter(),
				),
			},
			librarySearch: librarySearchQuery({
				entity: input.entity,
				source: input.source,
				search: args.value("search"),
				searchExpressions: [column(input.entity, "name")],
				...(input.image === undefined ? {} : { image: input.image }),
				...(input.subtitle === undefined ? {} : { subtitle: input.subtitle }),
			}).document,
		}),
	};
};
