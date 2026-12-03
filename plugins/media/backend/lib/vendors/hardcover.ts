import type { ScriptHost } from "@ryot-app/plugin-backend-sdk/core";
import { type ProviderSearchInput, searchPageDetails } from "@ryot-app/plugin-backend-sdk/provider";
import { asArray, asRecord } from "@ryot-app/plugin-backend-sdk/wire";
import { Effect } from "@ryot-app/plugin-kit/effect";
import type { JsonValue } from "@ryot-app/plugin-kit/schema";

import { MediaSandboxError } from "../failures";
import { numberValue, stringValue, type UnknownRecord } from "../records";
import { fetchVendorJson } from "./http";

export type HardcoverHost = Pick<ScriptHost, "httpCall" | "getPluginConfig">;

const HARDCOVER_GQL_URL = "https://api.hardcover.app/v1/graphql";

export const idValue = (value: unknown) => {
	if (typeof value === "number" && Number.isFinite(value)) {
		return String(value);
	}
	if (typeof value === "string") {
		const trimmed = value.trim();
		return trimmed ? trimmed : null;
	}
	return null;
};

export const getHardcoverApiKey = (host: HardcoverHost) =>
	host.getPluginConfig({ required: ["hardcoverApiKey"] }).pipe(
		Effect.mapBoth({
			onSuccess: ({ hardcoverApiKey }) => hardcoverApiKey,
			onFailure: (error) => ({
				...error,
				message: error.message || "Could not load Hardcover API key",
			}),
		}),
		Effect.flatMap((value) => {
			const apiKey = stringValue(value);
			if (!apiKey) {
				return Effect.fail(new MediaSandboxError({ message: "hardcoverApiKey is not configured" }));
			}
			return Effect.succeed(apiKey);
		}),
	);

export const hardcoverGql = (
	host: HardcoverHost,
	body: JsonValue,
	apiKey: string,
	failureMessage: string,
) =>
	fetchVendorJson(host, "Hardcover", failureMessage, "POST", HARDCOVER_GQL_URL, {
		body: JSON.stringify(body),
		headers: { Authorization: apiKey, "Content-Type": "application/json" },
	});

/** Searches Hardcover documents of `queryType`; `item` reads each hit's document into results. */
export const searchHardcover = <Item>(
	host: HardcoverHost,
	input: ProviderSearchInput,
	queryType: "book" | "series",
	failureMessage: string,
	item: (document: null | UnknownRecord) => ReadonlyArray<Item>,
) =>
	Effect.gen(function* () {
		const apiKey = yield* getHardcoverApiKey(host);
		const graphqlQuery = `
query SearchHardcover($query: String!) {
  search(
    page: ${input.page},
    per_page: ${input.pageSize},
    query: $query,
    query_type: "${queryType}"
  ) {
    results
  }
}
`;
		const payloadValue = yield* hardcoverGql(
			host,
			{ query: graphqlQuery, variables: { query: input.query } },
			apiKey,
			failureMessage,
		);
		const payload = asRecord(payloadValue);
		const resultsData = asRecord(asRecord(asRecord(payload?.["data"])?.["search"])?.["results"]);
		if (!resultsData) {
			return yield* new MediaSandboxError({
				message: "Hardcover returned invalid response structure",
			});
		}
		const found = numberValue(resultsData["found"]);
		const totalItems = found === null ? 0 : Math.max(0, Math.trunc(found));
		const items = asArray(resultsData["hits"]).flatMap((hit) =>
			item(asRecord(asRecord(hit)?.["document"])),
		);
		return { items, details: searchPageDetails(input, totalItems) };
	});
