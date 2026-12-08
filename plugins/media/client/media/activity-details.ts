import { Option, Schema } from "@ryot-io/plugin-kit/effect";

import { mediaActivityDetails } from "../../shared/activity-details";
import { consumedOnLabel } from "../../shared/consumed-on";
import { type MediaCopy, mediaList } from "../messages";

const { platform, consumedOn, completionExtent } = mediaActivityDetails;

export const completionExtentChoices = ({ local }: MediaCopy) =>
	completionExtent.choices.map((value) => ({
		value,
		label: local(completionExtent.choiceLabel(value)),
	}));

/** Where and how a record was consumed: its platform, sources and completion extent. */
export const mediaActivityDetailsLabel = (
	{ local, formatters }: MediaCopy,
	properties: Readonly<Record<string, unknown>>,
) => {
	const sources = Schema.decodeUnknownOption(consumedOn.schema)(properties["consumedOn"]);
	const extent = Schema.decodeUnknownOption(completionExtent.schema)(
		properties["completionExtent"],
	);
	const parts = [
		Option.getOrUndefined(Schema.decodeUnknownOption(platform.schema)(properties["platform"])),
		consumedOnLabel(Option.getOrNull(sources)),
		Option.isSome(extent) ? local(completionExtent.choiceLabel(extent.value)) : undefined,
	].filter((part) => part !== undefined);
	return parts.length === 0 ? undefined : mediaList(formatters, parts);
};
