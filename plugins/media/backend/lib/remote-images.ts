import { stringValue } from "@ryot-io/plugin-backend-sdk/wire";

import type { MediaImagePurposeSchema } from "../../shared/media-image";

type RemoteImage = {
	readonly url: string;
	readonly type: "remote";
	readonly sourceId?: string;
	readonly purpose: typeof MediaImagePurposeSchema.Type;
};

export const remoteImages = (
	...candidates: ReadonlyArray<
		readonly [url: unknown, purpose: RemoteImage["purpose"], sourceId?: string]
	>
): RemoteImage[] => {
	const seen = new Set<string>();
	const images: RemoteImage[] = [];
	for (const [value, purpose, sourceId] of candidates) {
		const url = stringValue(value);
		if (url !== null && !seen.has(url)) {
			seen.add(url);
			images.push({
				url,
				purpose,
				type: "remote",
				...(sourceId === undefined ? {} : { sourceId }),
			});
		}
	}
	return images;
};
