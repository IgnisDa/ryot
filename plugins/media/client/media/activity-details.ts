import { Option, Schema } from "@ryot-io/plugin-kit/effect";

import { mediaActivityDetails } from "../../shared/activity-details";
import { type MediaCopy, mediaMetadata } from "../messages";
import { mediaListLabel } from "./overview-state";

const { platform, consumedOn, completionExtent } = mediaActivityDetails;

export const completionExtentChoices = ({ local }: MediaCopy) =>
	completionExtent.choices.map((value) => ({
		value,
		label: local(completionExtent.choiceLabel(value)),
	}));

/** Where and how a record was consumed: its platform, sources and completion extent. */
export const mediaActivityDetailsLabel = (
	{ t, local, formatters }: MediaCopy,
	properties: Readonly<Record<string, unknown>>,
) => {
	const sources = Schema.decodeUnknownOption(consumedOn.schema)(properties["consumedOn"]);
	const extent = Schema.decodeUnknownOption(completionExtent.schema)(
		properties["completionExtent"],
	);
	const parts = [
		Option.getOrUndefined(Schema.decodeUnknownOption(platform.schema)(properties["platform"])),
		mediaListLabel(formatters, Option.getOrNull(sources)),
		Option.isSome(extent) ? local(completionExtent.choiceLabel(extent.value)) : undefined,
	].filter((part) => part !== undefined);
	return parts.length === 0 ? undefined : mediaMetadata(t, parts);
};
