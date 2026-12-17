import {
	GetPasswordChangeSessionDocument,
	RegisterUserDocument,
	UpdateUserDocument,
} from "@ryot/generated/graphql/backend/graphql";
import PurchaseCompleteEmail, {
	type PurchaseCompleteEmailProps,
} from "@ryot/transactional/emails/purchase-complete";
import { formatDateToNaiveDate } from "@ryot/ts-utils";
import dayjs from "dayjs";
import type {
	customerPurchases,
	customers,
	TProductTypes,
} from "~/drizzle/schema.server";
import {
	GRACE_PERIOD,
	getServerGqlService,
	getServerVariables,
	getUnkeyClient,
} from "./config.server";
import { sendEmail } from "./utilities.server";

type Customer = typeof customers.$inferSelect;

type CloudAuthDetails = Extract<
	NonNullable<PurchaseCompleteEmailProps["details"]>,
	{ __typename: "cloud" }
>["auth"];

export async function getCloudAuthDetails(
	userId: string,
	{ email, oidcIssuerId }: Customer,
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

export async function registerCloudUser({ email, oidcIssuerId }: Customer) {
	const serverVariables = getServerVariables();
	const { registerUser } = await getServerGqlService().request(
		RegisterUserDocument,
		{
			input: {
				adminAccessToken: serverVariables.SERVER_ADMIN_ACCESS_TOKEN,
				data: oidcIssuerId
					? { oidc: { email, issuerId: oidcIssuerId } }
					: { password: { username: email, password: "" } },
			},
		},
	);
	if (registerUser.__typename === "RegisterError") {
		console.error(registerUser);
		throw new Error("Failed to register user");
	}

	return registerUser.id;
}

export async function sendPurchaseNotice(
	customer: Customer,
	purchase: Pick<
		typeof customerPurchases.$inferSelect,
		"planType" | "renewOn" | "endsOn"
	>,
	details: PurchaseCompleteEmailProps["details"],
) {
	const element = PurchaseCompleteEmail({
		planType: purchase.planType,
		details,
		renewOn:
			purchase.renewOn && !purchase.endsOn
				? formatDateToNaiveDate(dayjs(purchase.renewOn))
				: undefined,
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
