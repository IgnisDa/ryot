import type { ScriptHost } from "@ryot-app/plugin-backend-sdk/core";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import type { JsonValue } from "@ryot-app/plugin-backend-sdk/wire";

import { MediaSandboxError } from "../failures";
import { stringValue } from "../records";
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
