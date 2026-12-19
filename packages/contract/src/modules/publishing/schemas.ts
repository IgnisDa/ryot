import { Message } from "@ryot-io/i18n/message";
import { Schema } from "effect";

import { EntityId } from "../../schema/brands";
import { IsoUtcString, strictStruct } from "../../schema/utils";
import { PluginPackageReference } from "../plugins/references";

const token = Schema.NonEmptyString.check(Schema.isMaxLength(128));
export const ShareSource = strictStruct({
	id: EntityId,
	kind: Schema.Literals(["collection", "item", "entry", "page"]),
});
export type ShareSource = typeof ShareSource.Type;
const heading = Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(180));
const body = Schema.Trimmed.check(Schema.isMaxLength(4000));
const layout = Schema.Literals(["grid", "list"]);
const SectionText = strictStruct({ heading, body: Schema.optional(body) });
export const Dataset = strictStruct({
	...PluginPackageReference.fields,
	query: Schema.NonEmptyString,
});
export const PublicationPlot = strictStruct({
	emphasis: Schema.Literals(["last", "peak"]),
	marks: Schema.NonEmptyArray(Schema.Literals(["area", "line", "bars", "points"])).check(
		Schema.isMaxLength(4),
		Schema.isUnique(),
	),
});
export type PublicationPlot = typeof PublicationPlot.Type;
const PlotSource = strictStruct({ design: PublicationPlot, revision: Schema.NonEmptyString });
export const DatasetOption = strictStruct({
	label: Message,
	dataset: Dataset,
	text: Schema.optional(Message),
	plot: Schema.optional(PlotSource),
	percent: Schema.optional(Message),
	images: Schema.optional(Schema.Boolean),
	choose: Schema.optional(Schema.Boolean),
	details: Schema.optional(Schema.Boolean),
});
export const RecordOption = strictStruct({
	name: Schema.String,
	text: Schema.Boolean,
	percent: Schema.Boolean,
	id: Schema.NonEmptyString,
	at: Schema.optional(IsoUtcString),
});
const RecordChoice = strictStruct({
	text: Schema.Boolean,
	percent: Schema.Boolean,
	id: Schema.NonEmptyString,
});
const Section = strictStruct({
	plot: Schema.optional(PlotSource),
	dataset: Schema.optional(Dataset),
	record: Schema.optional(RecordChoice),
	automatic: Schema.optional(Schema.Boolean),
	...SectionText.fields,
	images: Schema.Boolean,
	details: Schema.Boolean,
	filter: Schema.optional(heading),
	source: Schema.optional(ShareSource),
});
const Appearance = strictStruct({ intro: Schema.optional(body), layout: Schema.optional(layout) });
export const EntrySelection = strictStruct({
	date: Schema.Boolean,
	name: Schema.Boolean,
	fields: Schema.Array(Schema.NonEmptyString).check(Schema.isMaxLength(32)),
});
export const EntryOptions = Schema.Array(
	strictStruct({ id: Schema.String, name: Schema.String, kind: Schema.String }),
);
export const ShareRequest = strictStruct({
	entry: Schema.optional(EntrySelection),
	...Appearance.fields,
	source: ShareSource,
	images: Schema.Boolean,
	details: Schema.Boolean,
	title: Schema.optional(heading),
	filter: Schema.optional(heading),
	automatic: Schema.optional(Schema.Boolean),
	sections: Schema.optional(Schema.Array(Section).check(Schema.isMaxLength(15))),
});
export type ShareRequest = typeof ShareRequest.Type;
export const hasAutomaticSections = (request: ShareRequest) =>
	[request, ...(request.sections ?? [])].some((part) => part.automatic);
export const manualSharing = ({
	sections,
	automatic: _,
	...request
}: ShareRequest): ShareRequest => ({
	...request,
	...(sections
		? { sections: sections.map(({ plot: _plot, automatic: _automatic, ...part }) => part) }
		: {}),
});
export const AnswerFormat = Schema.Literals([
	"text",
	"number",
	"boolean",
	"date",
	"choice",
	"multiple",
	"photos",
	"location",
	"rating",
]);
export const PublishedFormat = Schema.Union([
	AnswerFormat,
	Schema.Literals(["feature", "gallery", "list", "article", "sequence", "series", "daily"]),
]);
export type PublishedFormat = typeof PublishedFormat.Type;
export const PublishedItem = strictStruct({
	key: token,
	name: Schema.String,
	format: PublishedFormat,
	image: Schema.NullOr(Schema.String),
	section: Schema.optional(Schema.Int),
	detail: Schema.NullOr(Schema.String),
	value: Schema.optional(Schema.Finite),
	percent: Schema.optional(Schema.Finite),
});
export type PublishedItem = typeof PublishedItem.Type;
export const PublishedContent = strictStruct({
	...Appearance.fields,
	title: Schema.String,
	items: Schema.Array(PublishedItem),
	sections: Schema.optional(
		Schema.Array(strictStruct({ ...SectionText.fields, plot: Schema.optional(PublicationPlot) })),
	),
});
export type PublishedContent = typeof PublishedContent.Type;
export const SharePreview = strictStruct({
	preparation: token,
	excluded: Schema.Int,
	content: PublishedContent,
	readOnly: Schema.optional(Schema.Boolean),
});
export const PageReference = strictStruct({ page: token });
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
export const LinkReference = strictStruct({
	...PageReference.fields,
	link: Schema.optional(token),
});
export const NewLink = strictStruct({
	...PageReference.fields,
	label: heading,
	expiresAt: Schema.optional(IsoUtcString),
});
export const AccessChange = strictStruct({
	...PageReference.fields,
	address: Schema.NullOr(PublicAddress),
});
export const SharedPageSummary = strictStruct({
	...PageReference.fields,
	...ShareRequest.fields,
	count: Schema.Int,
	title: Schema.String,
	active: Schema.Boolean,
	paused: Schema.Boolean,
	primary: Schema.Boolean,
	openedAt: Schema.NullOr(IsoUtcString),
	address: Schema.NullOr(PublicAddress),
	links: Schema.Array(
		strictStruct({
			id: token,
			label: heading,
			openedAt: Schema.NullOr(IsoUtcString),
			expiresAt: Schema.NullOr(IsoUtcString),
		}),
	),
});
export type SharedPageSummary = typeof SharedPageSummary.Type;
export const PublicVisit = strictStruct({
	embed: Schema.Boolean,
	path: Schema.String.check(
		Schema.isPattern(/^\/@[a-z][a-z0-9-]{1,39}(?:\/[a-z][a-z0-9-]{1,39})?$/),
	),
});
export const VisitorAccess = strictStruct({ ...PageReference.fields, token });
export const VisitorRead = strictStruct({
	...VisitorAccess.fields,
	item: Schema.optional(token),
	after: Schema.optional(token),
});
export type VisitorRead = typeof VisitorRead.Type;
export const VisitorResults = strictStruct({
	...PublishedContent.fields,
	nextCursor: Schema.NullOr(token),
	nextSection: Schema.optional(Schema.Int),
});
export const LinkResponse = strictStruct({ url: Schema.String });
export class SharingError extends Schema.TaggedError<
	SharingError,
	{ readonly brand: unique symbol }
>()("SharingError", { reason: Message }) {}
