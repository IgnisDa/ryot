import { Effect } from "effect";

import type { TPaymentProviders } from "~/drizzle/schema.server";
import { getServerVariables } from "~/server/config.server";
import { fromPromise, WebsiteFailure } from "~/server/effect.server";

import { subscriptionState } from "./purchase";

export const providerId = (id: string) => {
	if (!/^[a-zA-Z0-9_-]+$/.test(id)) {
		throw new Error("Invalid provider reference");
	}
	return id;
};
export const requestProvider = Effect.fn(function* (
	provider: TPaymentProviders,
	path: string,
	method?: string,
	body?: object,
) {
	const config = getServerVariables();
	const paddle = provider === "paddle";
	const sandbox = paddle ? config.PADDLE_SANDBOX : config.POLAR_SANDBOX;
	const host = paddle ? "paddle.com" : "polar.sh";
	const base = config.BILLING_SANDBOX_URL ?? `https://${sandbox ? "sandbox-" : ""}api.${host}`;
	const token = paddle ? config.PADDLE_SERVER_TOKEN : config.POLAR_ACCESS_TOKEN;
	const response = yield* fromPromise(() =>
		fetch(base + (paddle ? "" : "/v1") + path, {
			redirect: "error",
			method: method ?? "GET",
			body: JSON.stringify(body),
			signal: AbortSignal.timeout(10000),
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
				...(paddle ? {} : { "Polar-Version": "2026-04" }),
			},
		}),
	);
	if (!response.ok) {
		return yield* new WebsiteFailure({ cause: `Payment request failed (${response.status})` });
	}
	return response;
});

export const readSubscription = Effect.fn(function* (provider: TPaymentProviders, id: string) {
	const response = yield* requestProvider(provider, `/subscriptions/${providerId(id)}`);
	const value: unknown = yield* fromPromise(() => response.json());
	return yield* Effect.try({
		try: () => subscriptionState(provider, value),
		catch: (cause) => new WebsiteFailure({ cause }),
	});
});

export const endSubscription = Effect.fn(function* (
	provider: TPaymentProviders,
	id: string,
	owner: string,
) {
	const state = yield* readSubscription(provider, id);
	if (state.id !== id || state.customerId !== owner) {
		return yield* new WebsiteFailure({
			cause: "Subscription does not belong to the signed-in customer",
		});
	}
	if (state.status === "canceled") {
		return undefined;
	}
	const path = `/subscriptions/${providerId(id)}`;
	if (provider === "paddle") {
		yield* requestProvider(provider, path + "/cancel", "POST", { effective_from: "immediately" });
	} else {
		yield* requestProvider(provider, path, "DELETE");
	}
	return undefined;
});
