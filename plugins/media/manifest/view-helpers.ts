import type {
	AuthoredSavedViewExpressionColumn,
	EntityBrowserSummary,
} from "@ryot-io/plugin-kit/manifest";
import type { ScalarExpression } from "@ryot-io/plugin-kit/ryotql";
import { coalesce, column, literal, property, table } from "@ryot-io/plugin-kit/ryotql";

import { mediaArtworkPurpose, preferredMediaImageExpression } from "../shared/entity-presentations";
import { librarySummary, ownLibraryLink } from "../shared/library-summary";
import { catalogMessage } from "../shared/messages.generated";
import { averageUserRating } from "../shared/user-rating";
import { statusChoices } from "./browse";

type ViewExpressions = {
	readonly summary: EntityBrowserSummary;
	readonly table: {
		readonly image: ScalarExpression;
		readonly columns: readonly AuthoredSavedViewExpressionColumn[];
	};
};

const entity = table("entity", "entity");
const entityColumn = (name: string) => column(entity, name);
const entityImage = (slug: string) =>
	preferredMediaImageExpression(entity, mediaArtworkPurpose(slug));
const text = (expression: ScalarExpression) => ({ expression, displayKind: "text" as const });
const yearValue = (expression: ScalarExpression) => ({ expression, displayKind: "year" as const });
const duration = (expression: ScalarExpression) => ({
	expression,
	displayKind: "duration" as const,
});
const number = (expression: ScalarExpression) => ({ expression, displayKind: "number" as const });

const entityColumns = (slug: string): ViewExpressions["table"]["columns"] => {
	const name = {
		sort: "name",
		field: "name",
		label: catalogMessage("property.name"),
		...text(entityColumn("name")),
	};
	const year = {
		sort: "releaseDate",
		field: "publishYear",
		label: catalogMessage("table-column.year"),
		...yearValue(property(entity, "publishYear")),
	};
	if (slug === "person") {
		return [
			name,
			{
				field: "birthPlace",
				label: catalogMessage("property.birth-place"),
				...text(property(entity, "birthPlace")),
			},
		];
	}
	if (slug === "company") {
		return [
			name,
			{
				sort: "foundedYear",
				field: "foundedYear",
				label: catalogMessage("property.founded-year"),
				...yearValue(property(entity, "foundedYear")),
			},
		];
	}
	if (slug.endsWith("-group")) {
		return [
			name,
			{
				sort: "parts",
				field: "parts",
				label: catalogMessage("property.parts"),
				...number(property(entity, "parts")),
			},
		];
	}
	if (slug === "book" || slug === "comic-book") {
		return [
			name,
			year,
			{
				field: "pages",
				label: catalogMessage("property.pages"),
				...number(property(entity, "pages")),
			},
		];
	}
	if (slug === "show") {
		return [
			name,
			year,
			{
				field: "productionStatus",
				label: catalogMessage("table-column.production-status"),
				...text(property(entity, "productionStatus")),
			},
		];
	}
	if (slug === "movie" || slug === "audiobook") {
		return [
			name,
			year,
			{
				field: "runtime",
				label: catalogMessage("property.runtime"),
				...duration(property(entity, "runtime")),
			},
		];
	}
	if (slug === "anime") {
		return [
			name,
			year,
			{
				field: "episodes",
				label: catalogMessage("property.episodes"),
				...number(property(entity, "episodes")),
			},
		];
	}
	if (slug === "manga") {
		return [
			name,
			year,
			{
				field: "chapters",
				label: catalogMessage("property.chapters"),
				...number(property(entity, "chapters")),
			},
		];
	}
	if (slug === "podcast") {
		return [
			name,
			year,
			{
				field: "totalEpisodes",
				label: catalogMessage("property.episodes"),
				...number(property(entity, "totalEpisodes")),
			},
		];
	}
	if (slug === "video") {
		return [
			name,
			{
				field: "creatorName",
				label: catalogMessage("property.creator"),
				...text(property(entity, "creatorName")),
			},
			year,
		];
	}
	if (slug === "visual-novel") {
		return [
			name,
			year,
			{
				field: "lengthMinutes",
				label: catalogMessage("fact.length"),
				...duration(property(entity, "lengthMinutes")),
			},
		];
	}
	return [name, year];
};

const isTitle = (slug: string) =>
	slug !== "person" && slug !== "company" && !slug.endsWith("-group");

const userRating = (): AuthoredSavedViewExpressionColumn => ({
	sort: "userRating",
	field: "userRating",
	displayKind: "rating",
	label: catalogMessage("table-column.user-rating"),
	expression: averageUserRating(
		"tableReview",
		entityColumn("id"),
		entityColumn("entitySchemaPluginId"),
	),
});

const status = (slug: string): AuthoredSavedViewExpressionColumn => ({
	field: "status",
	displayKind: "text",
	choices: statusChoices(slug),
	label: catalogMessage("property.status"),
	expression: coalesce(librarySummary(ownLibraryLink(entity)).lifecycleState, literal("untracked")),
});

const tableColumns = (slug: string): ViewExpressions["table"]["columns"] => {
	const columns = entityColumns(slug);
	return isTitle(slug) ? [...columns, status(slug), userRating()] : columns;
};

const summarySubtitle = (
	columns: readonly AuthoredSavedViewExpressionColumn[],
): EntityBrowserSummary["subtitle"] => {
	const detail = columns[1];
	return detail !== undefined && (detail.displayKind === "year" || detail.displayKind === "text")
		? { field: detail.field, displayKind: detail.displayKind }
		: null;
};

export const buildViewExpressions = (slug: string): ViewExpressions => {
	const columns = tableColumns(slug);
	return {
		table: { columns, image: entityImage(slug) },
		summary: { image: "image", subtitle: summarySubtitle(columns) },
	};
};
