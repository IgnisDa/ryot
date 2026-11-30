import type { SystemConfigResponse } from "@ryot-app/contract/modules/system/contract";

export type UmamiCollectionType = "event" | "identify";

export type UmamiSettings = NonNullable<SystemConfigResponse["analytics"]["umami"]>;

export type UmamiEvent = {
	readonly url: string;
	readonly name?: string;
	readonly data?: Readonly<Record<string, string>>;
};

export type UmamiEnvironment = {
	readonly screen: string;
	readonly hostname: string;
	readonly language: string;
	readonly referrer: string;
};

export const umamiEndpoint = (hostUrl: string) => `${hostUrl.replace(/\/+$/, "")}/api/send`;

export const umamiRequestBody = (options: {
	readonly event: UmamiEvent;
	readonly distinctId: string;
	readonly settings: UmamiSettings;
	readonly type: UmamiCollectionType;
	readonly environment: UmamiEnvironment;
}) => ({
	type: options.type,
	payload: {
		id: options.distinctId,
		url: options.event.url,
		title: options.event.url,
		screen: options.environment.screen,
		website: options.settings.websiteId,
		hostname: options.environment.hostname,
		language: options.environment.language,
		referrer: options.environment.referrer,
		...(options.event.name === undefined ? {} : { name: options.event.name }),
		...(options.event.data === undefined ? {} : { data: options.event.data }),
	},
});

const reportedParams = new Set(["name", "slug", "publisher"]);

export const analyticsPath = (fullPath: string, params: Readonly<Record<string, string>>) => {
	const path = fullPath.replaceAll(/\$(\w*)/g, (token, key: string) =>
		reportedParams.has(key) ? (params[key] ?? token) : token,
	);
	return path.length > 1 ? path.replace(/\/$/, "") : path;
};
