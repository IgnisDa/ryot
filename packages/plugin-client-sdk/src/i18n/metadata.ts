import type { Message } from "@ryot-io/i18n/message";
import { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";

/** Separates short rendered metadata parts, such as a year and a runtime, with the locale's separator. */
export const joinMetadata = (t: (message: Message) => Text, parts: ReadonlyArray<string>): Text => {
	const last = parts.at(-1);
	if (last === undefined) {
		return Text("");
	}
	return parts
		.slice(0, -1)
		.reduceRight<Text>(
			(rest, first) => t(kernelMessage("common.format.metadata", { rest, first })),
			Text(last),
		);
};
