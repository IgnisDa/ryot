import type { PurchaseCompleteEmailProps } from "@ryot-io/email-templates/emails/purchase-complete";
import { UserId } from "@ryot-io/instance-contract/user";
import type { Dayjs } from "dayjs";
import { Effect } from "effect";
import type { HttpClient } from "effect/http";

import type { customer, TProductTypes } from "~/drizzle/schema.server";
import { getUnkeyClient } from "~/server/config.server";
import { fromPromise, type WebsiteFailure } from "~/server/effect.server";
import { provisionUser, resetUserPassword, setUserDisabled } from "~/server/instance-admin.server";

import { formatDateToNaiveDate, gracePeriodDays } from "./renewal";

export type Customer = typeof customer.$inferSelect;

const expiry = (renewOn: null | Dayjs) =>
	renewOn ? { expiry: formatDateToNaiveDate(renewOn.add(gracePeriodDays, "days")) } : undefined;

export const updateKeyAccess = (keyId: string, enabled: boolean, renewOn?: null | Dayjs) =>
	fromPromise(() =>
		getUnkeyClient().keys.updateKey({
			keyId,
			enabled,
			...(renewOn === undefined ? {} : { meta: expiry(renewOn) ?? {} }),
		}),
	);

export const setPurchaseAccess = Effect.fn(function* (
	customer: Customer,
	product: TProductTypes,
	enabled: boolean,
	renewOn?: null | Dayjs,
) {
	if (product === "cloud" && customer.ryotUserId) {
		yield* setUserDisabled(UserId.make(customer.ryotUserId), !enabled);
	}
	if (product === "self_hosted" && customer.unkeyKeyId) {
		yield* updateKeyAccess(customer.unkeyKeyId, enabled, renewOn);
	}
});

export const provisionCloudUser = Effect.fn(function* (
	customer: Customer,
	requestId: string,
	replayOnly: true | undefined,
) {
	const { email, oidcIssuerId } = customer;
	const account = {
		email,
		name: email,
		provisioning: { requestId, ownerId: customer.id, ...(replayOnly && { replayOnly }) },
	};
	const { userId } = yield* provisionUser(
		oidcIssuerId
			? { ...account, oidcIssuerId, provider: "oidc" }
			: { ...account, provider: "credential" },
	);
	return userId;
});

export const cloudPurchaseNotice = (
	customer: Customer,
	userId: string,
): Effect.Effect<
	NonNullable<PurchaseCompleteEmailProps["details"]>,
	WebsiteFailure,
	HttpClient.HttpClient
> =>
	Effect.gen(function* () {
		if (customer.oidcIssuerId) {
			return { kind: "cloud", auth: { provider: "google", email: customer.email } };
		}
		const reset = yield* resetUserPassword(UserId.make(userId));
		return {
			kind: "cloud",
			auth: { provider: "password", username: customer.email, passwordChangeUrl: reset.resetUrl },
		};
	});
