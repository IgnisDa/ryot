import type { TPaymentProviders } from "~/drizzle/schema.server";
import { billingTestOrigin, getServerVariables } from "./config.server";
import { subscriptionState } from "./purchase";

export function providerId(id: string) {
	if (!/^[a-zA-Z0-9_-]+$/.test(id))
		throw new Error("Invalid provider reference");
	return id;
}

export async function requestProvider(
	provider: TPaymentProviders,
	path: string,
	method = "GET",
	body?: object,
) {
	const config = getServerVariables();
	const paddle = provider === "paddle";
	const sandbox = paddle ? config.PADDLE_SANDBOX : config.POLAR_SANDBOX;
	const host = paddle ? "paddle.com" : "polar.sh";
	const base =
		billingTestOrigin() ?? `https://${sandbox ? "sandbox-" : ""}api.${host}`;
	const token = paddle ? config.PADDLE_SERVER_TOKEN : config.POLAR_ACCESS_TOKEN;
	const response = await fetch(base + (paddle ? "" : "/v1") + path, {
		method,
		redirect: "error",
		body: JSON.stringify(body),
		signal: AbortSignal.timeout(10000),
		headers: {
			Authorization: `Bearer ${token}`,
			"Content-Type": "application/json",
			...(paddle ? {} : { "Polar-Version": "2026-04" }),
		},
	});
	if (!response.ok)
		throw new Error(`${provider} request failed (${response.status})`);
	return response;
}

export async function readSubscription(
	provider: TPaymentProviders,
	id: string,
) {
	const response = await requestProvider(
		provider,
		`/subscriptions/${providerId(id)}`,
	);
	return subscriptionState(provider, await response.json());
}

export async function cancelSubscription(
	provider: TPaymentProviders,
	id: string,
	owner: string,
) {
	const state = await readSubscription(provider, id);
	if (state.id !== id || state.customerId !== owner)
		throw new Error("Subscription owner mismatch");
	const path = `/subscriptions/${providerId(id)}`;
	if (provider === "paddle")
		await requestProvider(provider, `${path}/cancel`, "POST", {
			effective_from: "immediately",
		});
	else await requestProvider(provider, path, "DELETE");
}
