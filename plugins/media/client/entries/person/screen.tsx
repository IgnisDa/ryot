import type { MediaSummaryOf } from "../../../shared/media-recipes";
import { personRecipes } from "../../../shared/person-recipes";
import { mediaSchemaAspects } from "../../../shared/schema-aspects";
import { creatorCreditSections } from "../../creator/credit-sections";
import { defineCreatorMediaSchema } from "../../media/creator-schema";
import { completedYearsBetween, formatLocalDateKey, mediaDateLabel } from "../../media/date";
import { mediaSourceLinks, type MediaSummaryFact } from "../../media/summary-state";
import type { MediaCopy } from "../../messages";

type PersonSummary = MediaSummaryOf<typeof personRecipes>;

/** Biography facts; `today` is the viewer's local `YYYY-MM-DD` date for the living age. */
export const personSummaryFacts = (
	{ text, formatters }: MediaCopy,
	person: PersonSummary,
	today: string,
): readonly MediaSummaryFact[] => {
	const { birthDate, deathDate } = person;
	const livingAge = birthDate === null ? undefined : completedYearsBetween(birthDate, today);
	const deathAge =
		birthDate === null || deathDate === null
			? undefined
			: completedYearsBetween(birthDate, deathDate);
	return [
		birthDate === null
			? undefined
			: {
					label: text("person.born"),
					value: mediaDateLabel(formatters, birthDate),
					suffix:
						deathDate === null && livingAge !== undefined
							? text("person.age", { years: livingAge })
							: undefined,
				},
		deathDate === null
			? undefined
			: {
					label: text("person.died"),
					value: mediaDateLabel(formatters, deathDate),
					suffix: deathAge === undefined ? undefined : text("person.aged", { years: deathAge }),
				},
		person.birthPlace === null
			? undefined
			: { value: person.birthPlace, label: text("person.birthplace") },
		person.gender === null ? undefined : { value: person.gender, label: text("property.gender") },
	].filter((fact) => fact !== undefined);
};

export const personSchema = defineCreatorMediaSchema({
	kind: "person",
	recipes: personRecipes,
	links: mediaSourceLinks,
	creditSections: creatorCreditSections(),
	artwork: { aspect: mediaSchemaAspects.person },
	facts: (person, copy) =>
		personSummaryFacts(copy, person, formatLocalDateKey(new Date().toISOString())),
});

export default personSchema.page;
