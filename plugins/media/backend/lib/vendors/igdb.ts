import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import { decodeHttpJson } from "@ryot-io/plugin-backend-sdk/http";
import { asRecord, numberValue, stringValue } from "@ryot-io/plugin-backend-sdk/wire";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";

import { MediaSandboxError } from "../failures";
import { cacheBestEffort, tokenCacheTtlSeconds } from "../host";
import { fetchVendorJson } from "./http";

export type IgdbHost = Pick<
	ScriptHost,
	"log" | "httpCall" | "getCachedValue" | "setCachedValue" | "getPluginConfig"
>;

const BASE_URL = "https://api.igdb.com/v4";
const AUTH_URL = "https://id.twitch.tv/oauth2/token";
const TOKEN_CACHE_KEY = "access_token";

type CachedToken = { clientId: string; accessToken: string };

const asCachedToken = (value: unknown): null | CachedToken => {
	const record = asRecord(value);
	const accessToken = record?.["accessToken"];
	const clientId = record?.["clientId"];
	if (typeof accessToken === "string" && typeof clientId === "string") {
		return { clientId, accessToken };
	}
	return null;
};

const getCredentials = (host: IgdbHost) =>
	host.getPluginConfig({ required: ["twitchClientId", "twitchClientSecret"] }).pipe(
		Effect.mapError((error) => ({
			...error,
			message: error.message || "Failed to retrieve Twitch credentials",
		})),
		Effect.flatMap(({ twitchClientId: clientIdValue, twitchClientSecret: clientSecretValue }) => {
			const clientId = stringValue(clientIdValue);
			const clientSecret = stringValue(clientSecretValue);
			if (!clientId) {
				return Effect.fail(
					new MediaSandboxError({
						message:
							"Twitch Client ID is not configured. Set twitchClientId in the plugin configuration.",
					}),
				);
			}
			if (!clientSecret) {
				return Effect.fail(
					new MediaSandboxError({
						message:
							"Twitch Client Secret is not configured. Set twitchClientSecret in the plugin configuration.",
					}),
				);
			}
			return Effect.succeed({ clientId, clientSecret });
		}),
	);

const getAccessToken = (host: IgdbHost) =>
	host.getCachedValue(TOKEN_CACHE_KEY).pipe(
		Effect.orElseSucceed(() => null),
		Effect.flatMap((cached) => {
			const cachedToken = asCachedToken(cached);
			if (cachedToken) {
				return Effect.succeed(cachedToken);
			}
			return getCredentials(host).pipe(
				Effect.flatMap(({ clientId, clientSecret }) => {
					const authUrl = `${AUTH_URL}?grant_type=client_credentials&client_id=${encodeURIComponent(clientId)}&client_secret=${encodeURIComponent(clientSecret)}`;
					return fetchVendorJson(
						host,
						"IGDB",
						"Twitch OAuth token request failed",
						"POST",
						authUrl,
						{ idempotent: true, headers: { "Content-Type": "application/x-www-form-urlencoded" } },
					).pipe(
						Effect.flatMap((response) => {
							const payload = asRecord(response);
							const accessTokenValue = stringValue(payload?.["access_token"]);
							if (!accessTokenValue) {
								return Effect.fail(
									new MediaSandboxError({ message: "Twitch OAuth returned no access token" }),
								);
							}
							const rawTokenTypeValue = payload?.["token_type"];
							const rawTokenType =
								typeof rawTokenTypeValue === "string" ? rawTokenTypeValue : "bearer";
							const tokenType = rawTokenType.charAt(0).toUpperCase() + rawTokenType.slice(1);
							const accessToken = `${tokenType} ${accessTokenValue}`;
							const token = { clientId, accessToken };
							return cacheBestEffort(
								host,
								TOKEN_CACHE_KEY,
								token,
								tokenCacheTtlSeconds(numberValue(payload?.["expires_in"])),
							);
						}),
					);
				}),
			);
		}),
	);

export const makeIgdbRequest = (host: IgdbHost, path: string, body: string) =>
	getAccessToken(host).pipe(
		Effect.flatMap(({ clientId, accessToken }) =>
			host
				.httpCall("POST", `${BASE_URL}/${path}`, {
					body,
					idempotent: true,
					headers: {
						"Client-ID": clientId,
						Accept: "application/json",
						Authorization: accessToken,
						"Content-Type": "text/plain",
					},
				})
				.pipe(
					Effect.mapError((error) => ({
						...error,
						message: error.message || `IGDB ${path} request failed`,
					})),
					Effect.flatMap((response) =>
						decodeHttpJson(response.body, "IGDB").pipe(
							Effect.flatMap((data) =>
								Schema.decodeUnknownEffect(Schema.Array(Schema.Unknown))(data).pipe(
									Effect.mapError(
										() =>
											new MediaSandboxError({
												message: `IGDB ${path} returned unexpected response format`,
											}),
									),
								),
							),
							Effect.map((data) => ({ data, headers: response.headers })),
						),
					),
				),
		),
	);

const igdbImageSizes = {
	artwork: { large: "t_1080p", display: "t_720p", thumbnail: "t_screenshot_med" },
	cover: { large: "t_1080p", thumbnail: "t_cover_big", display: "t_cover_big_2x" },
	screenshot: { large: "t_1080p", display: "t_720p", thumbnail: "t_screenshot_med" },
	logo: { large: "t_logo_med_2x", thumbnail: "t_logo_med", display: "t_logo_med_2x" },
} as const;

const igdbImageUrl = (size: string, imageId: string) =>
	`https://images.igdb.com/igdb/image/upload/${size}/${imageId}.jpg`;

/** The small rendition a search result shows. */
export const igdbThumbnailUrl = (imageId: string, purpose: keyof typeof igdbImageSizes) =>
	igdbImageUrl(igdbImageSizes[purpose].thumbnail, imageId);

export const igdbImage = <Purpose extends keyof typeof igdbImageSizes>(
	imageId: string,
	purpose: Purpose,
) => ({
	purpose,
	type: "remote" as const,
	thumbnailUrl: igdbThumbnailUrl(imageId, purpose),
	url: igdbImageUrl(igdbImageSizes[purpose].display, imageId),
	largeUrl: igdbImageUrl(igdbImageSizes[purpose].large, imageId),
});

export const readTotalItems = (
	headers: Readonly<Record<string, string>>,
	resultCount: number,
	offset: number,
) => {
	const raw = headers["x-count"];
	const parsed = typeof raw === "string" ? Number(raw) : Number.NaN;
	return Number.isFinite(parsed) ? parsed : resultCount + offset;
};

export const buildPagination = (
	offset: number,
	resultCount: number,
	totalItems: number,
	currentPage: number,
) => ({ totalItems, nextPage: offset + resultCount < totalItems ? currentPage + 1 : null });

export const toSlug = (value: string) =>
	value
		.toLowerCase()
		.replaceAll(/[^a-z0-9\s-]/g, "")
		.trim()
		.replaceAll(/\s+/g, "-")
		.replaceAll(/-+/g, "-");
