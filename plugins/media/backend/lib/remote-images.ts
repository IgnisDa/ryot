import { stringValue } from "@ryot-app/plugin-backend-sdk/wire";

import type { MediaImagePurposeSchema } from "../../shared/media-image";

type RemoteImage = {
	readonly url: string;
	readonly type: "remote";
	readonly purpose: typeof MediaImagePurposeSchema.Type;
};

export const remoteImages = (
	...candidates: ReadonlyArray<readonly [url: unknown, purpose: RemoteImage["purpose"]]>
): RemoteImage[] => {
	const seen = new Set<string>();
	const images: RemoteImage[] = [];
	for (const [value, purpose] of candidates) {
		const url = stringValue(value);
		if (url !== null && !seen.has(url)) {
			seen.add(url);
			images.push({ url, purpose, type: "remote" });
		}
	}
	return images;
};
