import {
	GetPasswordChangeSessionDocument,
	RegisterUserDocument,
	UpdateUserDocument,
} from "@ryot/generated/graphql/backend/graphql";
import PurchaseCompleteEmail, {
	type PurchaseCompleteEmailProps,
} from "@ryot/transactional/emails/purchase-complete";
import { formatDateToNaiveDate } from "@ryot/ts-utils";
import dayjs, { type Dayjs } from "dayjs";
import type { InferSelectModel } from "drizzle-orm";
import type {
	customers,
	TPlanTypes,
	TProductTypes,
} from "~/drizzle/schema.server";
import {
	GRACE_PERIOD,
	getServerGqlService,
	getServerVariables,
	getUnkeyClient,
} from "./config.server";
import { createUnkeyKey, sendEmail } from "./utilities.server";

type Customer = InferSelectModel<typeof customers>;

type CloudAuthDetails = Extract<
	NonNullable<PurchaseCompleteEmailProps["details"]>,
	{ __typename: "cloud" }
>["auth"];

async function getCloudAuthDetails(
	userId: string,
	email: string,
	oidcIssuerId: string | null,
): Promise<CloudAuthDetails> {
	if (oidcIssuerId) return { provider: "google", email };

	const { getPasswordChangeSession } = await getServerGqlService().request(
		GetPasswordChangeSessionDocument,
		{
			input: {
				userId,
				adminAccessToken: getServerVariables().SERVER_ADMIN_ACCESS_TOKEN,
			},
		},
	);

	return {
		username: email,
		provider: "password",
		passwordChangeUrl: getPasswordChangeSession.passwordChangeUrl,
	};
}

async function handleCloudPurchase(customer: Customer): Promise<{
	ryotUserId: string;
	unkeyKeyId: null;
	details: PurchaseCompleteEmailProps["details"];
}> {
	const { email, oidcIssuerId } = customer;
	const serverVariables = getServerVariables();

	if (customer.ryotUserId) {
		await getServerGqlService().request(UpdateUserDocument, {
			input: {
				isDisabled: false,
				userId: customer.ryotUserId,
				adminAccessToken: serverVariables.SERVER_ADMIN_ACCESS_TOKEN,
			},
		});
		const auth = await getCloudAuthDetails(
			customer.ryotUserId,
			email,
			oidcIssuerId,
		);
		return {
			unkeyKeyId: null,
			ryotUserId: customer.ryotUserId,
			details: { auth, __typename: "cloud" },
		};
	}

	const { registerUser } = await getServerGqlService().request(
		RegisterUserDocument,
		{
			input: {
				adminAccessToken: serverVariables.SERVER_ADMIN_ACCESS_TOKEN,
				data: oidcIssuerId
					? { oidc: { email: email, issuerId: oidcIssuerId } }
					: { password: { username: email, password: "" } },
			},
		},
	);
	if (registerUser.__typename === "RegisterError") {
		console.error(registerUser);
		throw new Error("Failed to register user");
	}

	const auth = await getCloudAuthDetails(registerUser.id, email, oidcIssuerId);

	return {
		unkeyKeyId: null,
		ryotUserId: registerUser.id,
		details: { auth, __typename: "cloud" },
	};
}

async function handleSelfHostedPurchase(
	customer: Customer,
	renewalDate: Dayjs | null,
): Promise<{
	ryotUserId: null;
	unkeyKeyId: string;
	details: PurchaseCompleteEmailProps["details"];
}> {
	const unkey = getUnkeyClient();

	if (customer.unkeyKeyId) {
		await unkey.keys.updateKey({
			enabled: true,
			keyId: customer.unkeyKeyId,
			meta: renewalDate
				? {
						expiry: formatDateToNaiveDate(
							renewalDate.add(GRACE_PERIOD, "days"),
						),
					}
				: {},
		});
		return {
			ryotUserId: null,
			unkeyKeyId: customer.unkeyKeyId,
			details: {
				__typename: "self_hosted",
				key: "API key reactivated with new expiry",
			},
		};
	}

	const created = await createUnkeyKey(
		customer,
		renewalDate ? renewalDate.add(GRACE_PERIOD, "days") : undefined,
	);
	return {
		ryotUserId: null,
		unkeyKeyId: created.keyId,
		details: { key: created.key, __typename: "self_hosted" },
	};
}

export async function provisionNewPurchase(
	customer: Customer,
	product: TProductTypes,
	renewOn: Date | null,
) {
	return product === "cloud"
		? handleCloudPurchase(customer)
		: handleSelfHostedPurchase(customer, renewOn ? dayjs(renewOn) : null);
}

export async function sendPurchaseNotice(
	customer: Customer,
	planType: TPlanTypes,
	renewOn: Date | null,
	details: PurchaseCompleteEmailProps["details"],
) {
	const element = PurchaseCompleteEmail({
		planType,
		details,
		renewOn: renewOn ? formatDateToNaiveDate(dayjs(renewOn)) : undefined,
	});
	if (!element) throw new Error("Missing purchase notice");
	await sendEmail({
		element,
		recipient: customer.email,
		subject: PurchaseCompleteEmail.subject,
	});
}

export async function setPurchaseAccess(
	customer: Customer,
	product: TProductTypes,
	enabled: boolean,
	renewOn: Date | null,
) {
	if (product === "cloud") {
		if (!customer.ryotUserId) throw new Error("Missing Cloud user");
		await getServerGqlService().request(UpdateUserDocument, {
			input: {
				isDisabled: !enabled,
				userId: customer.ryotUserId,
				adminAccessToken: getServerVariables().SERVER_ADMIN_ACCESS_TOKEN,
			},
		});
	} else {
		if (!customer.unkeyKeyId) throw new Error("Missing Pro key");
		await getUnkeyClient().keys.updateKey({
			enabled,
			keyId: customer.unkeyKeyId,
			meta: renewOn
				? {
						expiry: formatDateToNaiveDate(
							dayjs(renewOn).add(GRACE_PERIOD, "days"),
						),
					}
				: {},
		});
	}
}
