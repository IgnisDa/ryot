import { OAUTH_BROWSER_SCOPE } from "@ryot-io/contract/oauth";
import { ConnectedAppId } from "@ryot-io/contract/schema/brands";
import {
	column,
	defineRecipe,
	descending,
	type Recipe,
	selectedField,
	selectedRows,
	table,
} from "@ryot-io/ryotql";
import { Result, Schema } from "effect";

import { IsoDateString } from "./codecs";
import { withWriteAccess } from "./write-access";

const app = table("connectedApp", "app");

export const connectedAppsRecipe = defineRecipe({
	map: ({ apps }) =>
		Result.succeed({
			...apps,
			items: apps.items.map((item) => ({
				...withWriteAccess(item),
				observesBrowser: item.scopes.includes(OAUTH_BROWSER_SCOPE),
			})),
		}),
	queries: {
		apps: selectedRows(app, {
			limit: 50,
			orderBy: [descending(column(app, "createdAt")), descending(column(app, "id"))],
			selection: {
				id: selectedField(column(app, "id"), ConnectedAppId),
				name: selectedField(column(app, "name"), Schema.String),
				createdAt: selectedField(column(app, "createdAt"), IsoDateString),
				scopes: selectedField(column(app, "scopes"), Schema.Array(Schema.String)),
				lastUsedAt: selectedField(column(app, "lastUsedAt"), Schema.NullOr(IsoDateString)),
			},
		}),
	},
});

export type ConnectedAppItem = ConnectedAppsPage["items"][number];
export type ConnectedAppsPage = Recipe.Success<typeof connectedAppsRecipe>;
