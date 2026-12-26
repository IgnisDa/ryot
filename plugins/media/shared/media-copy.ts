import { Schema } from "@ryot-io/plugin-kit/effect";
import type { LocalMessage } from "@ryot-io/plugin-kit/messages";
import { type AuthoredPropertySchema, staticChoices } from "@ryot-io/plugin-kit/schema";

import { catalogMessage } from "./messages.generated";

export const mediaCopyRelationship = "media-copy";
export const mediaImportedCopyKey = (
	integrationSourceKey: string | undefined,
	source: string,
	sourceId: string,
) =>
	JSON.stringify(
		integrationSourceKey === undefined
			? ["import", source, sourceId]
			: ["integration", integrationSourceKey, sourceId],
	);
const mediaFormats = [
	"digital",
	"dvd",
	"blu-ray",
	"uhd-blu-ray",
	"hardcover",
	"paperback",
	"ebook",
	"cd",
	"vinyl",
	"cassette",
	"physical",
] as const;
const mediaResolutions = ["480", "576", "720", "1080", "2160", "4320"] as const;
const mediaScanTypes = ["progressive", "interlaced"] as const;
const mediaHdrFormats = ["sdr", "hdr10", "hdr10-plus", "hlg", "dolby-vision"] as const;
const mediaAudioCodecs = [
	"lpcm",
	"truehd",
	"dts",
	"dts-hd-ma",
	"dts-hd-hra",
	"ac3",
	"eac3",
	"aac",
	"flac",
	"opus",
	"mp3",
] as const;
const mediaSpatialFormats = ["dolby-atmos", "dts-x"] as const;
export const mediaAudioChannels = [
	"1.0",
	"2.0",
	"2.1",
	"3.0",
	"3.1",
	"4.0",
	"4.1",
	"5.0",
	"5.1",
	"6.0",
	"6.1",
	"7.0",
	"7.1",
] as const;
const specificationLabels = {
	cd: catalogMessage("ownership.choice.cd"),
	aac: catalogMessage("ownership.choice.aac"),
	ac3: catalogMessage("ownership.choice.ac3"),
	dts: catalogMessage("ownership.choice.dts"),
	dvd: catalogMessage("ownership.choice.dvd"),
	hlg: catalogMessage("ownership.choice.hlg"),
	mp3: catalogMessage("ownership.choice.mp3"),
	sdr: catalogMessage("ownership.choice.sdr"),
	eac3: catalogMessage("ownership.choice.eac3"),
	flac: catalogMessage("ownership.choice.flac"),
	lpcm: catalogMessage("ownership.choice.lpcm"),
	opus: catalogMessage("ownership.choice.opus"),
	hdr10: catalogMessage("ownership.choice.hdr10"),
	ebook: catalogMessage("ownership.choice.ebook"),
	vinyl: catalogMessage("ownership.choice.vinyl"),
	"dts-x": catalogMessage("ownership.choice.dts-x"),
	truehd: catalogMessage("ownership.choice.truehd"),
	digital: catalogMessage("ownership.choice.digital"),
	"blu-ray": catalogMessage("ownership.choice.blu-ray"),
	cassette: catalogMessage("ownership.choice.cassette"),
	physical: catalogMessage("ownership.choice.physical"),
	hardcover: catalogMessage("ownership.choice.hardcover"),
	paperback: catalogMessage("ownership.choice.paperback"),
	"dts-hd-ma": catalogMessage("ownership.choice.dts-hd-ma"),
	interlaced: catalogMessage("ownership.choice.interlaced"),
	"dts-hd-hra": catalogMessage("ownership.choice.dts-hd-hra"),
	"hdr10-plus": catalogMessage("ownership.choice.hdr10-plus"),
	progressive: catalogMessage("ownership.choice.progressive"),
	"dolby-atmos": catalogMessage("ownership.choice.dolby-atmos"),
	"uhd-blu-ray": catalogMessage("ownership.choice.uhd-blu-ray"),
	"dolby-vision": catalogMessage("ownership.choice.dolby-vision"),
};
export const mediaCopySpecification = (value: keyof typeof specificationLabels) =>
	specificationLabels[value];

const DateOnly = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/));

export const MediaCopyDetails = Schema.Struct({
	is3d: Schema.optionalKey(Schema.Boolean),
	acquiredOn: Schema.optionalKey(DateOnly),
	sourceAddedAt: Schema.optionalKey(Schema.String),
	format: Schema.optionalKey(Schema.Literals(mediaFormats)),
	hdr: Schema.optionalKey(Schema.Literals(mediaHdrFormats)),
	scanType: Schema.optionalKey(Schema.Literals(mediaScanTypes)),
	resolution: Schema.optionalKey(Schema.Literals(mediaResolutions)),
	audioCodec: Schema.optionalKey(Schema.Literals(mediaAudioCodecs)),
	audioChannels: Schema.optionalKey(Schema.Literals(mediaAudioChannels)),
	audioSpatialFormat: Schema.optionalKey(Schema.Literals(mediaSpatialFormats)),
});

export type MediaCopyDetails = typeof MediaCopyDetails.Type;

type MediaFormat = (typeof mediaFormats)[number];

const formatsByKind: Readonly<Record<string, readonly MediaFormat[]>> = {
	...Object.fromEntries(
		["book", "manga", "comic-book"].map((slug) => [slug, ["hardcover", "paperback", "ebook"]]),
	),
	...Object.fromEntries(
		["music", "audiobook", "podcast", "podcast-episode"].map((slug) => [
			slug,
			["digital", "cd", "vinyl", "cassette"],
		]),
	),
	...Object.fromEntries(
		["video-game", "visual-novel"].map((slug) => [slug, ["digital", "physical"]]),
	),
};

const filmFormats: readonly MediaFormat[] = [
	"digital",
	"dvd",
	"blu-ray",
	"uhd-blu-ray",
	"physical",
];

/** The formats a copy of a title of `entitySchemaSlug` comes in. */
export const mediaCopyFormats = (entitySchemaSlug: string) =>
	formatsByKind[entitySchemaSlug] ?? filmFormats;

/** Whether a copy has a picture and sound to describe, as one of a film or episode does. */
export const hasMediaCopySpecifications = (entitySchemaSlug: string) =>
	formatsByKind[entitySchemaSlug] === undefined;

export const MediaCopyProperties = Schema.Struct({
	...MediaCopyDetails.fields,
	source: Schema.optionalKey(Schema.NonEmptyString),
	seenInRun: Schema.optionalKey(Schema.NonEmptyString),
	origin: Schema.Literals(["manual", "import", "integration"]),
	legacySources: Schema.optionalKey(Schema.Array(Schema.String)),
	integrationSourceKey: Schema.optionalKey(Schema.NonEmptyString),
});

const choice = <Value extends string>(
	type: readonly Value[],
	label: LocalMessage,
	description: string,
	labelValue?: (value: NoInfer<Value>) => LocalMessage,
) => ({ label, description, type: "enum" as const, choices: staticChoices(type, labelValue) });

export const mediaCopyFields = {
	resolution: choice(
		mediaResolutions,
		catalogMessage("ownership.resolution"),
		"Nominal video resolution in lines",
	),
	acquiredOn: {
		type: "date",
		description: "Date the copy was acquired",
		label: catalogMessage("property.owned-on"),
	},
	hdr: choice(
		mediaHdrFormats,
		catalogMessage("ownership.hdr"),
		"Video dynamic range format",
		mediaCopySpecification,
	),
	is3d: {
		type: "boolean",
		label: catalogMessage("ownership.video-3d"),
		description: "Whether this copy contains 3D video",
	},
	format: choice(
		mediaFormats,
		catalogMessage("ownership.format"),
		"Physical or digital copy format",
		mediaCopySpecification,
	),
	scanType: choice(
		mediaScanTypes,
		catalogMessage("ownership.scan-type"),
		"Progressive or interlaced video",
		mediaCopySpecification,
	),
	sourceAddedAt: {
		type: "datetime",
		label: catalogMessage("ownership.source-added"),
		description: "Timestamp the source added this copy",
	},
	audioChannels: choice(
		mediaAudioChannels,
		catalogMessage("ownership.audio-channels"),
		"Speaker channel layout of the representative track",
	),
	audioCodec: choice(
		mediaAudioCodecs,
		catalogMessage("ownership.audio-codec"),
		"Audio codec of the representative track",
		mediaCopySpecification,
	),
	audioSpatialFormat: choice(
		mediaSpatialFormats,
		catalogMessage("ownership.audio-spatial-format"),
		"Spatial audio format",
		mediaCopySpecification,
	),
} satisfies AuthoredPropertySchema["fields"];

export const mediaCopyPropertiesSchema = {
	unknownKeys: "strict",
	fields: {
		...mediaCopyFields,
		source: {
			type: "string",
			label: catalogMessage("property.source"),
			description: "Source attribution for this copy",
		},
		integrationSourceKey: {
			type: "string",
			label: catalogMessage("property.source"),
			description: "Owning integration connection",
		},
		seenInRun: {
			type: "string",
			label: catalogMessage("property.source"),
			description: "Most recent inventory scan that observed the copy",
		},
		origin: {
			...choice(
				["manual", "import", "integration"],
				catalogMessage("property.source"),
				"Authority that created this copy",
			),
			validation: { required: true },
		},
		legacySources: {
			type: "array",
			label: catalogMessage("property.ownership-sources"),
			description: "Sources reported by the previous ownership model",
			items: {
				type: "string",
				description: "Reported source",
				label: catalogMessage("property.source"),
			},
		},
	},
} satisfies AuthoredPropertySchema;
