import { defineGroupMediaSchema } from "../../../client/media/group-schema";
import { fixtureSchema } from "../flat-media/schema-fixture";
import { groupFixtureRecipes } from "./recipes";

const GROUP_FIXTURE = {
	aspect: "portrait",
	kind: "movie_group",
	member: fixtureSchema,
	members: { unit: "book", verb: "watch" },
} as const;

export const groupFixtureSchema = defineGroupMediaSchema({
	...GROUP_FIXTURE,
	recipes: groupFixtureRecipes,
});
