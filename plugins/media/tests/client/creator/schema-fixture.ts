import { creatorCreditSections } from "../../../client/creator/credit-sections";
import { defineCreatorMediaSchema } from "../../../client/media/creator-schema";
import { creatorFixtureRecipes } from "./recipes";

export const creatorFixtureSchema = defineCreatorMediaSchema({
	kind: "person",
	recipes: creatorFixtureRecipes,
	artwork: { aspect: "portrait" },
	creditSections: creatorCreditSections(),
	links: () => [{ label: "Website", href: "https://creator.test" }],
	facts: () => [{ value: "7", icon: "hash", label: "Fixture fact" }],
});
