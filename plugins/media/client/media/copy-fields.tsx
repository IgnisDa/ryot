import type { MediaCopy, MediaText } from "../messages";

export const mediaCopyOption = (
	{ value, label }: { value: string; label?: undefined | Parameters<MediaCopy["local"]>[0] },
	{ local, display }: MediaCopy,
) => ({ value, label: label === undefined ? display(value) : local(label) });

export const mediaCopyBooleanOptions = (text: MediaText) => [
	{ value: "true", label: text("ownership.yes") },
	{ value: "false", label: text("ownership.no") },
];
