import { DisplayText, Message } from "@ryot-io/i18n/message";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { Schema } from "effect";

import { EntityId, PluginId } from "../../schema/brands";
import { JsonValue } from "../../schema/json";
import { IsoUtcString, strictStruct } from "../../schema/utils";
import { CalendarDate } from "../analytics/reporting";
import { AssetLocator, ManagedAssetLocator } from "../assets/schemas";
import { RatingScale } from "../events/rating-scale";
import { Filter, FilterField } from "../filters/schemas";
import { BrowseSort } from "../filters/sort";
import { PluginPackageReference, SavedViewReference } from "../plugins/references";

export const MAX_PAGE_SECTIONS = 15;
export const MAX_LIST_ITEMS = 1000;
export const MAX_TITLE_LENGTH = 180;

const token = Schema.NonEmptyString.check(Schema.isMaxLength(128));
const shortText = Schema.Trimmed.check(Schema.isMaxLength(MAX_TITLE_LENGTH));
const heading = shortText.check(Schema.isMinLength(1));
const longText = Schema.Trimmed.check(Schema.isMaxLength(4000));

/**
 * The exact value an owner chose to show: a browse field or item part with its owning definition, a
 * collection field, a tracker answer, or one of the built-in `itemFields`.
 */
const FieldId = Schema.NonEmptyString.check(Schema.isMaxLength(400));
export const itemFields = { cover: "cover", photo: "photo" } as const;
export const entryFields = { date: "date", name: "name" } as const;

export const PublishedQuery = strictStruct({
	...PluginPackageReference.fields,
	query: Schema.NonEmptyString,
});
export type PublishedQuery = typeof PublishedQuery.Type;

export const ListSource = Schema.Union([
	strictStruct({ id: EntityId, kind: Schema.Literal("collection") }),
	strictStruct({ kind: Schema.Literal("view"), reference: SavedViewReference }),
]);
export type ListSource = typeof ListSource.Type;

const ListSelection = {
	source: ListSource,
	filter: Schema.optional(Filter),
	sort: Schema.optional(Schema.NonEmptyString),
};
const NumbersSelection = {
	query: PublishedQuery,
	arguments: Schema.Record(Schema.NonEmptyString, JsonValue),
};

export const ListLayout = Schema.Literals(["gallery", "shelf", "list", "table"]);
export type ListLayout = typeof ListLayout.Type;

const sectionBase = {
	id: token,
	body: Schema.optional(longText),
	heading: Schema.optional(shortText),
};
const include = Schema.Array(FieldId).check(Schema.isMaxLength(64), Schema.isUnique());
const keepUpdated = Schema.Boolean;

export const PageSection = Schema.Union([
	strictStruct({
		...sectionBase,
		...ListSelection,
		include,
		keepUpdated,
		show: ListLayout,
		kind: Schema.Literal("list"),
		limit: Schema.optional(
			Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MAX_LIST_ITEMS })),
		),
	}),
	strictStruct({
		...sectionBase,
		include,
		keepUpdated,
		entityId: EntityId,
		kind: Schema.Literal("item"),
	}),
	strictStruct({
		...sectionBase,
		include,
		keepUpdated,
		kind: Schema.Literal("entry"),
		entryId: Schema.NonEmptyString,
	}),
	strictStruct({
		...sectionBase,
		...NumbersSelection,
		keepUpdated,
		kind: Schema.Literal("numbers"),
	}),
	strictStruct({ ...sectionBase, kind: Schema.Literal("text") }),
	strictStruct({ ...sectionBase, image: ManagedAssetLocator, kind: Schema.Literal("photo") }),
	strictStruct({
		...sectionBase,
		kind: Schema.Literal("link"),
		url: Schema.String.check(Schema.isMaxLength(2000), Schema.isPattern(/^https?:\/\/[^\s]+$/)),
	}),
]);
export type PageSection = typeof PageSection.Type;

export const PageAccent = Schema.Literals([
	"default",
	"blue",
	"teal",
	"purple",
	"orange",
	"crimson",
]);
export type PageAccent = typeof PageAccent.Type;

export const PageDraft = strictStruct({
	title: shortText,
	accent: PageAccent,
	byline: Schema.Boolean,
	introduction: Schema.optional(longText),
	cover: Schema.optional(ManagedAssetLocator),
	sections: Schema.Array(PageSection).check(
		Schema.isMaxLength(MAX_PAGE_SECTIONS),
		Schema.makeFilter((sections) => new Set(sections.map(({ id }) => id)).size === sections.length),
	),
});
export type PageDraft = typeof PageDraft.Type;

export const sectionKeepsUpdated = (section: PageSection) =>
	"keepUpdated" in section && section.keepUpdated;

/** Something a person can share from where they are looking at it. */
export const ShareTarget = Schema.Union([
	strictStruct({ ...ListSelection, kind: Schema.Literal("list") }),
	strictStruct({ entityId: EntityId, kind: Schema.Literal("item") }),
	strictStruct({ kind: Schema.Literal("entry"), entryId: Schema.NonEmptyString }),
	strictStruct({ ...NumbersSelection, kind: Schema.Literal("numbers") }),
]);
export type ShareTarget = typeof ShareTarget.Type;

/** Identifies what a page is mainly about, so sharing the same thing again finds its page. */
export const shareSubject = (target: PageSection | ShareTarget): null | string => {
	switch (target.kind) {
		case "item":
			return stableStringify(["item", target.entityId]);
		case "list":
			return stableStringify(["list", target.source, target.filter ?? null]);
		case "link":
		case "text":
		case "photo":
			break;
		case "entry":
			return stableStringify(["entry", target.entryId]);
		case "numbers":
			return stableStringify(["numbers", target.query, target.arguments]);
	}
	return null;
};

/** Bars suit amounts for each period. A line suits levels, such as a weight. */
export const PublishedMark = Schema.Literals(["bar", "line"]);
export const PublishedChart = strictStruct({
	mark: PublishedMark,
	/** How long each point of the chart lasts. */
	grouping: Schema.Literals(["day", "week", "month", "year"]),
});
export type PublishedChart = typeof PublishedChart.Type;

/** Text as published: the owner's own words, or a label in each interface language. */
export const PublishedText = Schema.Union([
	Schema.String,
	Schema.Record(Schema.String, Schema.String),
]);
export type PublishedText = typeof PublishedText.Type;

export const PublishedUnit = Schema.Literals(["minutes", "seconds"]);
export type PublishedUnit = typeof PublishedUnit.Type;

/** The dates a number covers. A number without one covers everything recorded. */
export const PublishedPeriod = strictStruct({ endDate: CalendarDate, startDate: CalendarDate });
export type PublishedPeriod = typeof PublishedPeriod.Type;

export const PublishedColumn = strictStruct({
	id: FieldId,
	label: PublishedText,
	/** The scale the owner rates on. Ratings are published out of a hundred. */
	scale: Schema.optional(RatingScale),
	/** The highest answer of a rating that is not out of a hundred. */
	maximum: Schema.optional(Schema.Int),
	unit: Schema.optional(PublishedUnit),
	choices: Schema.optional(Schema.Record(Schema.String, PublishedText)),
	type: Schema.Literals([
		"enum",
		"enum-list",
		"text",
		"text-list",
		"number",
		"rating",
		"date",
		"year",
		"boolean",
		"location",
	]),
});
export type PublishedColumn = typeof PublishedColumn.Type;

export const PublishedValue = Schema.Union([
	Schema.Null,
	Schema.String,
	Schema.Finite,
	Schema.Boolean,
	Schema.Array(Schema.String),
]);
export type PublishedValue = typeof PublishedValue.Type;

const publishedSection = <Image extends Schema.Top>(image: Image) => {
	const item = strictStruct({
		key: token,
		name: Schema.String,
		image: Schema.NullOr(image),
		part: Schema.optional(FieldId),
		values: Schema.Record(Schema.String, PublishedValue),
	});
	return {
		item,
		section: strictStruct({
			id: token,
			items: Schema.Array(item),
			next: Schema.NullOr(token),
			show: Schema.optional(ListLayout),
			url: Schema.optional(Schema.String),
			body: Schema.optional(Schema.String),
			columns: Schema.Array(PublishedColumn),
			chart: Schema.optional(PublishedChart),
			heading: Schema.optional(Schema.String),
			period: Schema.optional(PublishedPeriod),
			kind: Schema.Literals(["list", "item", "entry", "totals", "series", "text", "photo", "link"]),
		}),
	};
};
const publishedContent = <Image extends Schema.Top>(image: Image) =>
	strictStruct({
		accent: PageAccent,
		title: Schema.String,
		cover: Schema.NullOr(image),
		byline: Schema.NullOr(Schema.String),
		introduction: Schema.optional(Schema.String),
		sections: Schema.Array(publishedSection(image).section),
	});

export const PublishedItem = publishedSection(Schema.String).item;
export type PublishedItem = typeof PublishedItem.Type;
export const PublishedSection = publishedSection(Schema.String).section;
export type PublishedSection = typeof PublishedSection.Type;
export const PublishedContent = publishedContent(Schema.String);
export type PublishedContent = typeof PublishedContent.Type;
/** A preview shows the owner's own images, or the inline thumbnail of a tracker photo. */
export const PreviewContent = publishedContent(Schema.Union([AssetLocator, Schema.String]));
export type PreviewContent = typeof PreviewContent.Type;

export const ShareField = strictStruct({
	id: FieldId,
	label: DisplayText,
	/** Whether a listed item has a value for it. */
	filled: Schema.Boolean,
	/** Whether it starts shown. */
	included: Schema.Boolean,
	about: Schema.Literals(["item", "owner"]),
});
export type ShareField = typeof ShareField.Type;

export const ShareArgument = strictStruct({
	label: DisplayText,
	key: Schema.NonEmptyString,
	choices: Schema.Array(strictStruct({ label: DisplayText, value: Schema.String })),
});

export const SectionPreview = strictStruct({
	id: token,
	total: Schema.Int,
	excluded: Schema.Int,
	/** The source has more items than one section can show. */
	truncated: Schema.Boolean,
	name: Schema.NullOr(DisplayText),
	fields: Schema.Array(ShareField),
	filters: Schema.Array(FilterField),
	arguments: Schema.Array(ShareArgument),
	/** `pro` when the section's own filter or period needs Pro to read. */
	state: Schema.Literals(["pro", "ready", "empty", "missing"]),
	sorts: Schema.Array(strictStruct({ key: Schema.NonEmptyString, ...BrowseSort.fields })),
});
export type SectionPreview = typeof SectionPreview.Type;

export const SharePreview = strictStruct({
	/** Everything the page would reveal; publishing fails when the library no longer matches it. */
	digest: token,
	content: PreviewContent,
	requiresPro: Schema.Boolean,
	sections: Schema.Array(SectionPreview),
});
export type SharePreview = typeof SharePreview.Type;

export const PageReference = strictStruct({ page: token });
const revision = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
export const SavePage = strictStruct({
	draft: PageDraft,
	page: Schema.optional(strictStruct({ revision, id: token })),
});
export const SavedPage = strictStruct({ revision, page: token });
export const PublishPage = strictStruct({ ...SavedPage.fields, digest: token });
/** Publishing again continues until every image is ready. */
export const PublishProgress = Schema.Union([
	strictStruct({ state: Schema.Literal("published") }),
	strictStruct({ done: Schema.Int, total: Schema.Int, state: Schema.Literal("preparing") }),
]);
export type PublishProgress = typeof PublishProgress.Type;

const slug = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]{1,39}$/));
export const PublicAddress = strictStruct({
	handle: slug,
	embed: Schema.Boolean,
	indexed: Schema.Boolean,
	path: Schema.optional(slug),
});
export type PublicAddress = typeof PublicAddress.Type;
export const publicPath = (address: PublicAddress) =>
	`/@${address.handle}${address.path ? "/" + address.path : ""}`;

export const PageAudience = Schema.Literals(["private", "link", "public"]);
export type PageAudience = typeof PageAudience.Type;
export const AudienceChange = Schema.Union([
	strictStruct({ ...PageReference.fields, audience: Schema.Literal("private") }),
	strictStruct({ ...PageReference.fields, audience: Schema.Literal("link") }),
	strictStruct({
		...PageReference.fields,
		address: PublicAddress,
		audience: Schema.Literal("public"),
	}),
]);

export const LinkReference = strictStruct({ ...PageReference.fields, link: token });
export const NewLink = strictStruct({
	...PageReference.fields,
	label: heading,
	expiresAt: Schema.optional(IsoUtcString),
});
export const PageLink = strictStruct({
	id: token,
	label: Schema.NullOr(heading),
	openedAt: Schema.NullOr(IsoUtcString),
	expiresAt: Schema.NullOr(IsoUtcString),
});
export const LinkResponse = strictStruct({ url: Schema.String });

export const SharedPageSummary = strictStruct({
	...PageReference.fields,
	accent: PageAccent,
	title: Schema.String,
	/** Never published. */
	draft: Schema.Boolean,
	audience: PageAudience,
	/** Edited since it was last published. */
	changed: Schema.Boolean,
	/** A section stopped updating until the owner looks at it. */
	attention: Schema.Boolean,
	links: Schema.Array(PageLink),
	cover: Schema.NullOr(Schema.String),
	subject: Schema.NullOr(Schema.String),
	openedAt: Schema.NullOr(IsoUtcString),
	address: Schema.NullOr(PublicAddress),
	items: Schema.Array(strictStruct({ name: Schema.String, image: Schema.NullOr(Schema.String) })),
});
export type SharedPageSummary = typeof SharedPageSummary.Type;

export const OwnedPage = strictStruct({ revision, draft: PageDraft, summary: SharedPageSummary });
export type OwnedPage = typeof OwnedPage.Type;

export const NumbersOption = strictStruct({
	...NumbersSelection,
	label: DisplayText,
	name: Schema.NullOr(Schema.String),
	presentation: Schema.Literals(["totals", "series"]),
});
/** A starting point a plugin declares, or the profile every account can start from. */
export const StartingPointReference = Schema.Union([
	strictStruct({ kind: Schema.Literal("profile") }),
	strictStruct({
		...PluginPackageReference.fields,
		slug: Schema.NonEmptyString,
		kind: Schema.Literal("plugin"),
	}),
]);
export type StartingPointReference = typeof StartingPointReference.Type;
export const StartingPointOption = strictStruct({
	title: DisplayText,
	icon: Schema.String,
	description: DisplayText,
	reference: StartingPointReference,
	/** The kind of item to pick before the page can start. */
	choose: Schema.NullOr(strictStruct({ pluginId: PluginId, entitySchemaSlug: Schema.String })),
});
export const ItemKind = strictStruct({
	label: DisplayText,
	pluginId: PluginId,
	entitySchemaSlug: Schema.String,
});
export const ShareSources = strictStruct({
	items: Schema.Array(ItemKind),
	numbers: Schema.Array(NumbersOption),
	startingPoints: Schema.Array(StartingPointOption),
	lists: Schema.Array(
		strictStruct({ name: DisplayText, source: ListSource, icon: Schema.NullOr(Schema.String) }),
	),
});
export type ShareSources = typeof ShareSources.Type;

export const StartPage = Schema.Union([
	strictStruct({ target: ShareTarget, kind: Schema.Literal("target") }),
	strictStruct({
		reference: StartingPointReference,
		entityId: Schema.optional(EntityId),
		kind: Schema.Literal("starting-point"),
	}),
]);

export const PublicVisit = strictStruct({
	embed: Schema.Boolean,
	path: Schema.String.check(
		Schema.isPattern(/^\/@[a-z][a-z0-9-]{1,39}(?:\/[a-z][a-z0-9-]{1,39})?$/),
	),
});
export const VisitorAccess = strictStruct({ ...PageReference.fields, token });
export const VisitorRows = Schema.Union([
	strictStruct({ ...VisitorAccess.fields, after: token, section: token }),
	strictStruct({ ...VisitorAccess.fields, item: token }),
]);
export type VisitorRows = typeof VisitorRows.Type;
export const VisitorRowsResult = strictStruct({
	section: token,
	next: Schema.NullOr(token),
	items: Schema.Array(PublishedItem),
});

export class SharingError extends Schema.TaggedError<
	SharingError,
	{ readonly brand: unique symbol }
>()("SharingError", {
	reason: Message,
	code: Schema.Literals([
		"pro",
		"empty",
		"large",
		"limit",
		"stale",
		"title",
		"expiry",
		"address",
		"changed",
		"disabled",
		"unavailable",
	]),
}) {}
