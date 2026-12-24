import {
	IntegrationProvider,
	type UserIntegrationsQuery,
} from "@ryot/generated/graphql/backend/graphql";
import { zodCheckboxAsString } from "@ryot/ts-utils";
import { z } from "zod";
import { zodCommaDelimitedString } from "~/lib/shared/validation";

export type Integration = UserIntegrationsQuery["userIntegrations"][number];

type FieldType =
	| "text"
	| "number"
	| "select"
	| "password"
	| "textarea"
	| "multiselect";

export interface FieldConfig {
	name: string;
	label: string;
	rows?: number;
	type: FieldType;
	notRequired?: true;
	description?: string;
	placeholder?: string;
	options?: { value: string; label: string }[];
	transform?: (value: string | undefined) => unknown;
}

interface ProviderConfig {
	fields?: FieldConfig[];
	capabilities: {
		isPro?: true;
		isYank?: true;
		isPush?: true;
		showUrl?: true;
		progressAdjustment?: true;
		syncToOwnedCollection?: true;
	};
}

const tagIdsTransform = (val: string | undefined) =>
	val
		? val
				.split(",")
				.map((id) => Number.parseInt(id.trim(), 10))
				.filter((id) => !Number.isNaN(id))
		: undefined;

const disabledSitesTransform = (val: string | undefined) =>
	val ? val.split("\n").filter((line) => line.trim() !== "") : undefined;

export const PROVIDER_CONFIGS: Record<IntegrationProvider, ProviderConfig> = {
	[IntegrationProvider.Audiobookshelf]: {
		capabilities: {
			isYank: true,
			progressAdjustment: true,
			syncToOwnedCollection: true,
		},
		fields: [
			{
				type: "text",
				label: "Base Url",
				name: "audiobookshelfBaseUrl",
			},
			{
				type: "text",
				label: "Token",
				name: "audiobookshelfToken",
			},
		],
	},
	[IntegrationProvider.Komga]: {
		capabilities: {
			isYank: true,
			progressAdjustment: true,
			syncToOwnedCollection: true,
		},
		fields: [
			{ name: "komgaBaseUrl", label: "Base Url", type: "text" },
			{
				type: "password",
				label: "API Key",
				name: "komgaApiKey",
			},
		],
	},
	[IntegrationProvider.PlexYank]: {
		capabilities: {
			isYank: true,
			progressAdjustment: true,
			syncToOwnedCollection: true,
		},
		fields: [
			{
				type: "text",
				label: "Base URL",
				name: "plexYankBaseUrl",
			},
			{
				type: "text",
				label: "Plex token",
				name: "plexYankToken",
			},
		],
	},
	[IntegrationProvider.YoutubeMusic]: {
		capabilities: {
			isPro: true,
			isYank: true,
			progressAdjustment: true,
		},
		fields: [
			{
				type: "select",
				label: "Timezone",
				name: "youtubeMusicTimezone",
				options: Intl.supportedValuesOf("timeZone").map((tz) => ({
					value: tz,
					label: tz,
				})),
			},
			{
				type: "text",
				label: "Auth Cookie",
				name: "youtubeMusicAuthCookie",
				description: "Follow the link above to obtain the correct cookie",
			},
		],
	},
	[IntegrationProvider.PlexSink]: {
		capabilities: { showUrl: true, progressAdjustment: true },
		fields: [
			{
				type: "text",
				notRequired: true,
				label: "Username",
				name: "plexSinkUsername",
				description: "Must exactly match Account.title in Plex webhooks",
			},
		],
	},
	[IntegrationProvider.JellyfinPush]: {
		capabilities: { isPro: true, isPush: true },
		fields: [
			{
				type: "text",
				label: "Base URL",
				name: "jellyfinPushBaseUrl",
			},
			{
				type: "text",
				label: "Username",
				name: "jellyfinPushUsername",
			},
			{
				type: "password",
				label: "Password",
				notRequired: true,
				name: "jellyfinPushPassword",
			},
		],
	},
	[IntegrationProvider.Radarr]: {
		capabilities: { isPush: true },
		fields: [
			{
				type: "text",
				label: "Base Url",
				name: "radarrBaseUrl",
			},
			{ name: "radarrApiKey", label: "Token", type: "text" },
			{
				type: "number",
				label: "Profile ID",
				name: "radarrProfileId",
			},
			{
				type: "text",
				label: "Root Folder",
				name: "radarrRootFolderPath",
			},
			{
				type: "multiselect",
				label: "Collections",
				name: "radarrSyncCollectionIds",
			},
			{
				type: "text",
				label: "Tag IDs",
				notRequired: true,
				placeholder: "1,2,3",
				name: "radarrTagIds",
				transform: tagIdsTransform,
				description: "Comma separated list of tag IDs to apply to new items",
			},
		],
	},
	[IntegrationProvider.Sonarr]: {
		capabilities: { isPush: true },
		fields: [
			{
				type: "text",
				label: "Base Url",
				name: "sonarrBaseUrl",
			},
			{ name: "sonarrApiKey", label: "Token", type: "text" },
			{
				type: "number",
				label: "Profile ID",
				name: "sonarrProfileId",
			},
			{
				type: "text",
				label: "Root Folder",
				name: "sonarrRootFolderPath",
			},
			{
				type: "multiselect",
				label: "Collections",
				name: "sonarrSyncCollectionIds",
			},
			{
				type: "text",
				label: "Tag IDs",
				notRequired: true,
				placeholder: "1,2,3",
				name: "sonarrTagIds",
				transform: tagIdsTransform,
				description: "Comma separated list of tag IDs to apply to new items",
			},
		],
	},
	[IntegrationProvider.RyotBrowserExtension]: {
		capabilities: { isPro: true, showUrl: true, progressAdjustment: true },
		fields: [
			{
				rows: 4,
				type: "textarea",
				notRequired: true,
				label: "Disabled Sites",
				transform: disabledSitesTransform,
				placeholder: "netflix.com\nhbo.com",
				name: "ryotBrowserExtensionDisabledSites",
				description:
					"Extension is enabled on all sites by default. Enter one domain per line where extension should be disabled",
			},
		],
	},
	[IntegrationProvider.Emby]: {
		capabilities: { showUrl: true, progressAdjustment: true },
	},
	[IntegrationProvider.GenericJson]: {
		capabilities: { showUrl: true, progressAdjustment: true },
	},
	[IntegrationProvider.JellyfinSink]: {
		capabilities: { showUrl: true, progressAdjustment: true },
		fields: [
			{
				type: "text",
				label: "Username",
				notRequired: true,
				name: "jellyfinSinkUsername",
				description:
					"If specified, only webhooks for this user will be processed. Leave empty to process webhooks for all users.",
			},
			{
				type: "select",
				notRequired: true,
				label: "Metadata Provider",
				name: "jellyfinSinkMetadataProvider",
				description:
					"The metadata provider used to match media. Defaults to TMDB.",
				options: [
					{ label: "TMDB", value: "tmdb" },
					{ label: "TVDB", value: "tvdb" },
				],
			},
		],
	},
	[IntegrationProvider.Kodi]: {
		capabilities: { showUrl: true, progressAdjustment: true },
	},
};

const createProviderSpecificsSchema = () => {
	const schemas: Record<string, z.ZodTypeAny> = {};

	for (const config of Object.values(PROVIDER_CONFIGS)) {
		if (!config.fields) continue;
		for (const field of config.fields) {
			let fieldSchema: z.ZodTypeAny;

			switch (field.type) {
				case "text":
				case "password":
				case "textarea":
				case "select":
					fieldSchema = field.transform
						? z.string().optional().transform(field.transform)
						: z.string().optional();
					break;
				case "number":
					fieldSchema = z.number().optional();
					break;
				case "multiselect":
					fieldSchema = zodCommaDelimitedString.optional();
					break;
				default:
					fieldSchema = z.unknown().optional();
			}

			schemas[field.name] = fieldSchema;
		}
	}

	return z.object(schemas).optional();
};

export const createOrUpdateSchema = z.object({
	name: z.string().optional(),
	integrationId: z.string().optional(),
	minimumProgress: z.string().optional(),
	maximumProgress: z.string().optional(),
	isDisabled: zodCheckboxAsString.optional(),
	providerSpecifics: createProviderSpecificsSchema(),
	syncToOwnedCollection: zodCheckboxAsString.optional(),
	provider: z.enum(IntegrationProvider).optional(),
	extraSettings: z.object({
		consumedOn: z.string().optional(),
		disableOnContinuousErrors: zodCheckboxAsString,
	}),
});

const getProviderCapabilities = (provider: IntegrationProvider) =>
	PROVIDER_CONFIGS[provider]?.capabilities || {};

export const isProProvider = (provider: IntegrationProvider) =>
	!!getProviderCapabilities(provider).isPro;

export const supportsSyncToOwnedCollection = (provider: IntegrationProvider) =>
	!!getProviderCapabilities(provider).syncToOwnedCollection;

export const shouldShowUrl = (provider: IntegrationProvider) =>
	!!getProviderCapabilities(provider).showUrl;

export const supportsProgressAdjustment = (provider: IntegrationProvider) =>
	!!getProviderCapabilities(provider).progressAdjustment;

export const supportsConsumedOn = (provider: IntegrationProvider) =>
	provider !== IntegrationProvider.PlexYank &&
	supportsProgressAdjustment(provider);
