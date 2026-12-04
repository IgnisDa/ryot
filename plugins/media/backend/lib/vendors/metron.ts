import type { ScriptHost } from "@ryot-app/plugin-backend-sdk/core";
import { DateTime, Effect, Option } from "@ryot-app/plugin-backend-sdk/effect";
import { asRecord } from "@ryot-app/plugin-backend-sdk/wire";

import { type ComicBookFormat, comicBookFormats } from "../../../shared/comic-book-format";
import { MediaSandboxError } from "../failures";
import { numberValue, stringValue } from "../records";
import { fetchVendorJson } from "./http";

export type MetronHost = Pick<ScriptHost, "httpCall" | "getPluginConfig">;

export const getIdentifier = (value: unknown) => {
	const numeric = numberValue(value);
	if (numeric !== null) {
		return String(Math.trunc(numeric));
	}
	return stringValue(value);
};

export const parseMetronYear = (value: unknown) => {
	const date = stringValue(value);
	if (!date) {
		return null;
	}
	const parsed = DateTime.make(date);
	if (Option.isNone(parsed)) {
		return null;
	}
	return DateTime.getPartUtc(parsed.value, "year");
};

export const getMetronCredentials = (host: MetronHost) =>
	Effect.gen(function* () {
		const { metronUsername: usernameValue, metronPassword: passwordValue } = yield* host
			.getPluginConfig({ required: ["metronUsername", "metronPassword"] })
			.pipe(
				Effect.mapError((error) => ({
					...error,
					message: error.message || "Could not load Metron username",
				})),
			);
		const username = stringValue(usernameValue);
		const password = stringValue(passwordValue);
		if (!username || !password) {
			return yield* new MediaSandboxError({
				message:
					"Metron credentials are not configured. Set metronUsername and metronPassword in the plugin configuration.",
			});
		}
		return { username, password };
	});

export const loadMetronJson = (host: MetronHost, url: string, failureMessage: string) =>
	getMetronCredentials(host).pipe(
		Effect.flatMap((credentials) =>
			fetchVendorJson(host, "Metron", failureMessage, "GET", url, {
				headers: {
					Authorization: `Basic ${btoa(`${credentials.username}:${credentials.password}`)}`,
				},
			}),
		),
	);

export const metronSeriesTypeIds = {
	omnibus: 15,
	hardcover: 8,
	"one-shot": 5,
	"annual-series": 6,
	"graphic-novel": 9,
	"single-issue": 13,
	"limited-series": 11,
	"trade-paperback": 10,
	"digital-chapters": 12,
} as const satisfies Record<ComicBookFormat, number>;

const metronSeriesNameSuffixes: Partial<Record<ComicBookFormat, string>> = {
	hardcover: "HC",
	"graphic-novel": "GN",
	"trade-paperback": "TPB",
};

export const metronSeriesFormat = (seriesType: unknown) => {
	const id = numberValue(asRecord(seriesType)?.["id"]);
	return comicBookFormats.find((format) => metronSeriesTypeIds[format] === id) ?? null;
};

export const metronSeriesName = (series: Record<string, unknown>) => {
	const name = stringValue(series["name"]);
	if (!name) {
		return null;
	}
	const yearBegan = numberValue(series["year_began"]);
	const year = yearBegan === null ? "" : ` (${yearBegan})`;
	const format = metronSeriesFormat(series["series_type"]);
	if (format === "digital-chapters") {
		return `${name}${year} Digital`;
	}
	const suffix = format === null ? undefined : metronSeriesNameSuffixes[format];
	return suffix === undefined ? `${name}${year}` : `${name} ${suffix}${year}`;
};

export const metronIssueName = (
	seriesName: string,
	format: null | ComicBookFormat,
	number: unknown,
) => {
	const issueNumber = stringValue(number);
	if (!issueNumber) {
		return seriesName;
	}
	return format === "digital-chapters"
		? `${seriesName} Chapter #${issueNumber}`
		: `${seriesName} #${issueNumber}`;
};

export const metronListedIssueName = (issue: null | Record<string, unknown>) =>
	stringValue(issue?.["issue"]);
