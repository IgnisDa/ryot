import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { Clock, Effect } from "effect";
import { createCookie, redirectDocument } from "react-router";
import { $path } from "safe-routes";
import { z } from "zod";

import { customer } from "~/drizzle/schema.server";
import { getCancellation } from "~/features/billing/checkout-status.server";
import { formatDateToNaiveDate } from "~/features/billing/renewal";
import { startUrl } from "~/lib/general";
import { assignPaymentProvider, getDb, getServerVariables } from "~/server/config.server";
import { fromPromise, WebsiteFailure } from "~/server/effect.server";

const sessionCookie = () =>
	createCookie("WebsiteAuth", {
		path: "/",
		httpOnly: true,
		sameSite: "lax",
		maxAge: 60 * 60 * 24 * 365,
		secure: new URL(getServerVariables().FRONTEND_URL).protocol === "https:",
		secrets: [sha256Hex("ryot-website-session\0" + getServerVariables().SERVER_ADMIN_ACCESS_TOKEN)],
	});

export const signInCustomer = Effect.fn(function* (
	email: string,
	options: { redirectTo?: string; oidcIssuerId?: string } = {},
) {
	const { oidcIssuerId } = options;
	const db = getDb();
	const created = (yield* fromPromise(() =>
		db
			.insert(customer)
			.values({ email, oidcIssuerId, paymentProvider: assignPaymentProvider(email) })
			.onConflictDoNothing()
			.returning({ id: customer.id }),
	)).at(0);
	const account =
		created ??
		(yield* fromPromise(() => db.query.customer.findFirst({ where: { email } }))) ??
		(oidcIssuerId &&
			(yield* fromPromise(() => db.query.customer.findFirst({ where: { oidcIssuerId } }))));
	if (!account) {
		return yield* new WebsiteFailure({ cause: "Customer registration failed" });
	}
	const signedAt = yield* Clock.currentTimeMillis;
	const cookie = yield* fromPromise(() =>
		sessionCookie().serialize({
			signedAt,
			id: account.id,
			deletion: options.redirectTo?.startsWith("/delete-account") ? options.redirectTo : undefined,
		}),
	);
	return redirectDocument(options.redirectTo ?? $path("/me"), {
		headers: { "Set-Cookie": cookie },
	});
});

export const signOutCustomer = Effect.fn(function* () {
	const cookie = yield* fromPromise(() =>
		sessionCookie().serialize("", { maxAge: 0, expires: new Date(0) }),
	);
	return redirectDocument(startUrl, { headers: { "Set-Cookie": cookie } });
});

export const getCustomerFromCookie = Effect.fn(function* (request: Request, deletionPath?: string) {
	const cookie = yield* fromPromise((): Promise<unknown> =>
		sessionCookie().parse(request.headers.get("cookie")),
	);
	const session = z
		.object({ id: z.uuid(), signedAt: z.number(), deletion: z.string().optional() })
		.safeParse(cookie);
	if (
		!session.success ||
		(deletionPath &&
			(session.data.deletion !== deletionPath ||
				(yield* Clock.currentTimeMillis) - session.data.signedAt > 300000))
	) {
		return null;
	}
	const account = yield* fromPromise(() =>
		getDb().query.customer.findFirst({ where: { id: session.data.id } }),
	);
	return account && account.email !== account.id + "@deleted.invalid" ? account : null;
});

const proKeyState = (account: typeof customer.$inferSelect) => {
	if (account.proKeyHash) {
		return "current" as const;
	}
	return account.unkeyKeyId ? ("legacy" as const) : null;
};

export const getCustomerWithActivePurchases = Effect.fn(function* (request: Request) {
	const account = yield* getCustomerFromCookie(request);
	if (!account) {
		return null;
	}
	const purchases = yield* fromPromise(() =>
		getDb().query.customerPurchase.findMany({
			orderBy: { productType: "asc" },
			where: { customerId: account.id, cancelledOn: { isNull: true } },
			columns: {
				id: true,
				endsOn: true,
				renewOn: true,
				isTrial: true,
				planType: true,
				isSuspended: true,
				productType: true,
				paymentProvider: true,
				providerSubscriptionId: true,
			},
		}),
	);
	const isSelfHosted = purchases.some(
		(purchase) => !purchase.isSuspended && purchase.productType === "self_hosted",
	);
	return {
		...account,
		proKey: isSelfHosted ? proKeyState(account) : null,
		unkeyKeyId: isSelfHosted ? account.unkeyKeyId : null,
		ryotUserId: purchases.some(
			(purchase) => !purchase.isSuspended && purchase.productType === "cloud",
		)
			? account.ryotUserId
			: null,
		purchases: purchases.map((purchase) => ({
			id: purchase.id,
			isTrial: purchase.isTrial,
			planType: purchase.planType,
			isSuspended: purchase.isSuspended,
			productType: purchase.productType,
			paymentProvider: purchase.paymentProvider,
			isCancelling: getCancellation(purchase.id),
			providerSubscriptionId: purchase.providerSubscriptionId,
			endsOn: purchase.endsOn ? formatDateToNaiveDate(purchase.endsOn) : null,
			renewOn: purchase.renewOn ? formatDateToNaiveDate(purchase.renewOn) : null,
		})),
	};
});
