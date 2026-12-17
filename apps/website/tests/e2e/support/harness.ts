import { fileURLToPath } from "node:url";

import { startFakeHttpServerScoped } from "@ryot-io/testing/fake-http-server";
import { reserveTestPort } from "@ryot-io/testing/ports";
import { postgresTestSetup } from "@ryot-io/testing/postgres-container";
import { captureTestProcess, stopTestProcess } from "@ryot-io/testing/process";
import { waitForHttpProcess } from "@ryot-io/testing/process-readiness";
import { webRequest } from "@ryot-io/testing/web-request";
import { defineRelations, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { Effect, Schedule, Schema } from "effect";

import {
	billingEvent,
	customer,
	customerPurchase,
	responseReport,
	responseReportTotal,
	ticket,
} from "../../../app/drizzle/schema.server";
import { fromPromise, WebsiteFailure } from "../../../app/server/effect.server";
import { startInbox } from "./inbox";

export const paddleSecret = "website-e2e-paddle";
export const polarSecret = "website-e2e-polar";

export const providerStates = new Map<string, Map<string, unknown>>();

const cwd = fileURLToPath(new URL("../../..", import.meta.url));

export const startWebsite = Effect.fn(function* (
	input: {
		polar?: boolean;
		keyUpdate?: () => Effect.Effect<Response>;
		instance?: { origin: string; adminToken: string };
	} = {},
) {
	const dbUrl = yield* postgresTestSetup({ label: "website" });
	const inbox = yield* startInbox();
	const port = yield* reserveTestPort;
	const origin = `http://127.0.0.1:${port}`;
	const states = new Map<string, unknown>();
	yield* Effect.acquireRelease(
		Effect.sync(() => providerStates.set(origin, states)),
		() => Effect.sync(() => providerStates.delete(origin)),
	);
	const subscriptions = yield* startFakeHttpServerScoped((url, req) => {
		if (
			(req.method === "POST" && url.pathname === "/transactions") ||
			(req.method === "PATCH" && url.pathname.startsWith("/transactions/"))
		) {
			return Effect.gen(function* () {
				const { items } = yield* Schema.decodeUnknownEffect(
					Schema.Struct({ items: Schema.Array(Schema.Struct({ price_id: Schema.String })) }),
				)(yield* Effect.promise((): Promise<unknown> => req.json()));
				const id =
					req.method === "PATCH"
						? url.pathname.slice("/transactions/".length)
						: "txn_test_" + states.size;
				const response = {
					data: {
						id,
						status: "ready",
						items: items.map((item) => ({ price: { id: item.price_id } })),
					},
				};
				states.set("/transactions/" + id, response);
				return Response.json(response);
			}).pipe(Effect.orDie);
		}
		if (req.method === "POST" && url.pathname === "/v1/checkouts/") {
			return Effect.gen(function* () {
				const { products } = yield* Schema.decodeUnknownEffect(
					Schema.Struct({ products: Schema.Array(Schema.String) }),
				)(yield* Effect.promise((): Promise<unknown> => req.json()));
				const id = "checkout_" + states.size;
				const response = {
					id,
					status: "open",
					product_id: products[0],
					url: "https://checkout.example/" + id,
				};
				states.set("/v1/checkouts/" + id, response);
				return Response.json(response);
			}).pipe(Effect.orDie);
		}
		if (req.method !== "GET") {
			return Response.json({ ok: true });
		}
		const state = states.get(url.pathname);
		if (state === 503) {
			return new Response(null, { status: 503 });
		}
		return state ? Response.json(state) : new Response(null, { status: 404 });
	});
	const turnstile = yield* startFakeHttpServerScoped((_url, req) =>
		Effect.promise(() => req.text()).pipe(
			Effect.map((body) =>
				Response.json({ success: new URLSearchParams(body).get("response") === "valid-captcha" }),
			),
		),
	);
	const unkey = yield* startFakeHttpServerScoped((url, req) => {
		const meta = { requestId: "req_website_e2e" };
		switch (url.pathname) {
			case "/v2/keys.updateKey":
				return input.keyUpdate?.() ?? Response.json({ meta, data: {} });
			case "/v2/keys.verifyKey":
				return fromPromise(() => req.json()).pipe(
					Effect.orDie,
					Effect.map((payload: unknown) => {
						if (typeof payload === "object" && payload && "key" in payload) {
							if (payload.key === "upstream-failure") {
								return new Response(null, { status: 502 });
							}
							if (payload.key === "valid-key") {
								return Response.json({
									meta,
									data: { valid: true, code: "VALID", meta: { expiry: "2031-01-01" } },
								});
							}
							if (payload.key === "impossible-expiry-key") {
								return Response.json({
									meta,
									data: { valid: true, code: "VALID", meta: { expiry: "2031-02-30" } },
								});
							}
						}
						return Response.json({ meta, data: { valid: false, code: "NOT_FOUND" } });
					}),
				);
			default:
				return new Response(null, { status: 404 });
		}
	});
	const settings = {
		HOST: "127.0.0.1",
		PORT: String(port),
		DATABASE_URL: dbUrl,
		FRONTEND_URL: origin,
		SERVER_SMTP_USER: "",
		POLAR_SANDBOX: "true",
		NODE_ENV: "production",
		PADDLE_SANDBOX: "true",
		SERVER_SMTP_PASSWORD: "",
		SERVER_SMTP_SECURE: "false",
		UNKEY_SERVER_URL: unkey.url,
		SERVER_SMTP_SERVER: "127.0.0.1",
		UNKEY_ROOT_KEY: "test-unkey-root",
		POLAR_ACCESS_TOKEN: "test-website",
		PADDLE_CLIENT_TOKEN: "test-website",
		PADDLE_SERVER_TOKEN: "test-website",
		TURNSTILE_VERIFY_URL: turnstile.url,
		SERVER_OIDC_CLIENT_ID: "test-client",
		SERVER_SMTP_MAILBOX: "e2e@ryot.test",
		SERVER_SMTP_PORT: String(inbox.port),
		POLAR_WEBHOOK_SECRET_KEY: polarSecret,
		BILLING_SANDBOX_URL: subscriptions.url,
		PADDLE_WEBHOOK_SECRET_KEY: paddleSecret,
		TURNSTILE_SITE_KEY: "turnstile-e2e-site",
		POLAR_AB_PERCENT: input.polar ? "100" : "0",
		SERVER_OIDC_ISSUER_URL: "http://127.0.0.1:1",
		TURNSTILE_SECRET_KEY: "turnstile-e2e-secret",
		SERVER_OIDC_CLIENT_SECRET: "test-client-secret",
		UNKEY_PRO_VERIFICATION_KEY: "test-unkey-verify",
		RYOT_BASE_URL: input.instance?.origin ?? "http://127.0.0.1:1",
		SERVER_ADMIN_ACCESS_TOKEN: input.instance?.adminToken ?? "test-website-admin-key",
	};
	const launch = Effect.acquireRelease(
		Effect.sync(() =>
			Bun.spawn([process.execPath, "--no-orphans", "server.ts"], {
				cwd,
				stdin: "ignore",
				stdout: "inherit",
				stderr: "inherit",
				env: { ...process.env, ...settings },
			}),
		),
		(process) => stopTestProcess(process, "2 seconds"),
	);
	let child = yield* launch;
	const ready = () => waitForHttpProcess(`${origin}/health`, "Website", child);
	yield* ready();
	const restart = Effect.gen(function* () {
		yield* stopTestProcess(child, "2 seconds");
		child = yield* launch;
		yield* ready();
	});
	const db = yield* Effect.acquireRelease(
		Effect.sync(() =>
			drizzle(dbUrl, { relations: defineRelations({ customer, billingEvent, customerPurchase }) }),
		),
		(connection) => Effect.promise(() => connection.$client.end()),
	);
	const completedEvent = (id: string) =>
		fromPromise(() => db.query.billingEvent.findFirst({ where: { id } })).pipe(
			Effect.filterOrFail(
				(row) => !!row?.completedOn,
				() => new WebsiteFailure({ cause: "Payment event not completed" }),
			),
			Effect.retry({ times: 60, schedule: Schedule.spaced("100 millis") }),
		);
	const customerIdFor = Effect.fn(function* (email: string) {
		const account = yield* fromPromise(() => db.query.customer.findFirst({ where: { email } }));
		if (!account) {
			return yield* new WebsiteFailure({ cause: "Customer not found" });
		}
		return account.id;
	});
	const customerFor = Effect.fn(function* (id: string) {
		const account = yield* fromPromise(() => db.query.customer.findFirst({ where: { id } }));
		if (!account) {
			return yield* new WebsiteFailure({ cause: "Customer not found" });
		}
		return account;
	});
	const giveLegacyProKey = (id: string, unkeyKeyId: string) =>
		fromPromise(() =>
			db.update(customer).set({ unkeyKeyId, proKeyHash: null }).where(eq(customer.id, id)),
		);
	const insertPurchase = (purchase: typeof customerPurchase.$inferInsert) =>
		fromPromise(() => db.insert(customerPurchase).values(purchase));
	const giveCloudGrant = Effect.fn(function* (customerId: string, ryotUserId: string) {
		yield* fromPromise(() =>
			db.update(customer).set({ ryotUserId }).where(eq(customer.id, customerId)),
		);
		yield* insertPurchase({
			customerId,
			isGrant: true,
			planType: "lifetime",
			productType: "cloud",
		});
	});
	const giveProGrant = Effect.fn(function* (customerId: string) {
		yield* giveLegacyProKey(customerId, "key_manual");
		yield* insertPurchase({
			customerId,
			isGrant: true,
			planType: "lifetime",
			productType: "self_hosted",
		});
	});
	const purchasesFor = (customerId: string) =>
		fromPromise(() =>
			db.query.customerPurchase.findMany({ where: { customerId }, orderBy: { createdOn: "desc" } }),
		);
	return {
		inbox,
		unkey,
		origin,
		restart,
		customerFor,
		purchasesFor,
		giveProGrant,
		subscriptions,
		customerIdFor,
		completedEvent,
		giveCloudGrant,
		insertPurchase,
		giveLegacyProKey,
		expireClosedTickets: fromPromise(() => db.update(ticket).set({ updatedOn: new Date(0) })),
		expireReports: fromPromise(() => db.update(responseReport).set({ created: new Date(0) })),
		reportTotals: fromPromise(() =>
			db.select().from(responseReportTotal).orderBy(responseReportTotal.reason),
		),
		replaceDeletionOperation: (id: string, deletionOperation: string) =>
			fromPromise(() => db.update(customer).set({ deletionOperation }).where(eq(customer.id, id))),
		setCheckoutStatus(id: string, status: "expired" | "succeeded") {
			const path = "/v1/checkouts/" + id;
			const current = states.get(path);
			if (!current || typeof current !== "object") {
				throw new Error("Checkout missing");
			}
			states.set(path, { ...current, status });
		},
		checkConfig: (
			overrides: Partial<
				Pick<typeof settings, "POLAR_SANDBOX" | "PADDLE_SANDBOX" | "BILLING_SANDBOX_URL">
			>,
		) =>
			captureTestProcess({
				cwd,
				env: { ...settings, ...overrides },
				args: [
					"--eval",
					'import { getServerVariables } from "./app/server/config.server.ts"; getServerVariables();',
				],
			}),
	};
});

export const postWebsiteForm = (origin: string, intent: string, fields: Record<string, string>) =>
	webRequest(new URL(`/?index&intent=${intent}`, origin), {
		method: "POST",
		redirect: "manual",
		body: new URLSearchParams(fields),
	});

export const readLoginCode = Effect.fn(function* (
	inbox: Effect.Success<ReturnType<typeof startInbox>>,
	email: string,
) {
	const message = yield* inbox.findMessage(email);
	const code = /\b[0-9]{6}\b/.exec(message.text ?? "")?.[0];
	if (!code) {
		return yield* new WebsiteFailure({ cause: "Login code absent from email" });
	}
	return code;
});

export const signInThroughWebsite = Effect.fn(function* (
	website: Effect.Success<ReturnType<typeof startWebsite>>,
	email: string,
	redirectTo?: string,
) {
	const { inbox, origin } = website;
	const requested = yield* postWebsiteForm(origin, "sendLoginCode", {
		email,
		turnstileToken: "valid-captcha",
	});
	if (requested.status !== 302) {
		return yield* new WebsiteFailure({ cause: `Login code request returned ${requested.status}` });
	}
	const otpCode = yield* readLoginCode(inbox, email);
	const verified = yield* postWebsiteForm(origin, "registerWithEmail", {
		email,
		otpCode,
		redirectTo: redirectTo ?? "/me",
	});
	const cookie = verified.headers.getSetCookie()[0]?.split(";")[0];
	if (verified.status !== 302 || !cookie) {
		return yield* new WebsiteFailure({
			cause: `Login code verification returned ${verified.status}`,
		});
	}
	return cookie;
});

export const readProKey = Effect.fn(function* (
	inbox: Effect.Success<ReturnType<typeof startInbox>>,
	email: string,
	subject: string,
) {
	const messages = inbox.messages.filter(
		(message) =>
			message.subject === subject &&
			[message.to].flat().some((to) => to?.value.some((box) => box.address === email)),
	);
	const key = /\bryot_pro_[0-9a-f]{64}\b/.exec(messages.at(-1)?.text ?? "")?.[0];
	if (!key) {
		return yield* new WebsiteFailure({ cause: "Pro key absent from email" });
	}
	return key;
});
