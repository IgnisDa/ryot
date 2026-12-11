import { Result, Schema } from "@ryot-io/plugin-kit/effect";
import {
	column,
	defineRecipe,
	descending,
	eq,
	literal,
	selectedField,
	selectedRows,
	table,
} from "@ryot-io/plugin-kit/ryotql";

/** The items the person added most recently, of every type. */
export const recentRecipe = () => {
	const item = table("entity", "item");
	return defineRecipe({
		map: ({ recent }) => Result.succeed(recent.items),
		queries: {
			recent: selectedRows(item, {
				limit: 20,
				where: eq(column(item, "ownership"), literal("own")),
				orderBy: [descending(column(item, "createdAt")), descending(column(item, "id"))],
				selection: {
					id: selectedField(column(item, "id"), Schema.String),
					name: selectedField(column(item, "name"), Schema.String),
					createdAt: selectedField(column(item, "createdAt"), Schema.String),
				},
			}),
		},
	});
};
