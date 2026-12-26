import { TwoFactorStatus } from "@ryot-io/contract/modules/account/schemas";
import { UserId } from "@ryot-io/contract/schema/brands";
import { UserPreferences } from "@ryot-io/contract/schema/user-preferences";
import {
	column,
	defineRecipe,
	type Recipe,
	selectedField,
	selectedRow,
	table,
} from "@ryot-io/ryotql";
import { Result, Schema } from "effect";

const user = table("user", "user");

export const userSettingsRecipe = defineRecipe({
	map: ({ user: current }) => Result.succeed(current),
	queries: {
		user: selectedRow(user, {
			selection: {
				id: selectedField(column(user, "id"), UserId),
				name: selectedField(column(user, "name"), Schema.String),
				email: selectedField(column(user, "email"), Schema.String),
				preferences: selectedField(column(user, "preferences"), UserPreferences),
				image: selectedField(column(user, "image"), Schema.NullOr(Schema.String)),
				timeZoneAssumed: selectedField(column(user, "timeZoneAssumed"), Schema.Boolean),
				gettingStartedDismissed: selectedField(
					column(user, "gettingStartedDismissed"),
					Schema.Boolean,
				),
			},
		}),
	},
});

export type UserSettingsResult = Recipe.Success<typeof userSettingsRecipe>;

export const twoFactorStatusRecipe = defineRecipe({
	map: ({ user: current }) => Result.succeed(current.status),
	queries: {
		user: selectedRow(user, {
			selection: { status: selectedField(column(user, "twoFactorStatus"), TwoFactorStatus) },
		}),
	},
});

export const passkeyCountRecipe = defineRecipe({
	map: ({ user: current }) => Result.succeed(current.count),
	queries: {
		user: selectedRow(user, {
			selection: { count: selectedField(column(user, "passkeyCount"), Schema.Int) },
		}),
	},
});
