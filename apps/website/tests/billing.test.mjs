import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import getPort from "get-port";
import postgres from "postgres";
import { createCookie } from "react-router";
import { SMTPServer } from "smtp-server";

const secret = "test-website-billing";
const cloudPrice = "pri_01kzgt4b5zv0tg75f2e5ss8nrk";
const proProduct = "d159c4bb-7de0-46f4-9d80-23f0b81cc599";
const proPrice = "519d6a36-f140-4e42-b1a2-b22a4613faba";

async function start(t) {
	const pg = await new PostgreSqlContainer("postgres:18-alpine").start();
	const db = postgres(pg.getConnectionUri());
	const cwd = await mkdtemp(join(tmpdir(), "ryot-website-"));
	const messages = [];
	const received = [];
	const states = new Map();
	const smtp = new SMTPServer({
		onAuth(auth, _session, done) {
			done(null, { user: auth.username });
		},
		disabledCommands: ["STARTTLS"],
		onData(stream, session, done) {
			stream.resume();
			stream.on("end", () => {
				messages.push(session.envelope);
				done();
			});
		},
	});
	const services = createServer(async (req, res) => {
		let raw = "";
		for await (const chunk of req) raw += chunk;
		const body = raw ? JSON.parse(raw) : null;
		received.push({ path: req.url, method: req.method, body });
		res.setHeader("Content-Type", "application/json");
		if (req.method === "GET") {
			if (!states.has(req.url)) res.statusCode = 404;
			res.end(JSON.stringify(states.get(req.url) ?? {}));
			return;
		}
		if (req.url === "/graphql") {
			res.end(
				JSON.stringify({
					data: {
						registerUser: { __typename: "StringIdObject", id: "cloud-user" },
						updateUser: { id: "cloud-user" },
					},
				}),
			);
		} else {
			res.end(
				JSON.stringify({
					meta: { requestId: "test" },
					data:
						req.url === "/v2/keys.createKey"
							? { keyId: "pro-key", key: "test-key" }
							: {},
				}),
			);
		}
	});
	let child;
	async function stop() {
		if (child?.exitCode === null && child.signalCode === null) {
			child.kill("SIGKILL");
			await once(child, "exit");
		}
	}
	t.after(async () => {
		await stop();
		services.close();
		smtp.close();
		await db.end();
		await pg.stop();
		await rm(cwd, { recursive: true, force: true });
	});
	smtp.listen(0, "127.0.0.1");
	await once(smtp.server, "listening");
	services.listen(0, "127.0.0.1");
	await once(services, "listening");
	const service = "http://127.0.0.1:" + services.address().port;
	await mkdir(join(cwd, "tmp"));
	await symlink(resolve("app"), join(cwd, "app"));
	const port = await getPort();
	const origin = "http://127.0.0.1:" + port;
	const env = {
		NODE_ENV: "production",
		HOST: "127.0.0.1",
		PORT: String(port),
		DATABASE_URL: pg.getConnectionUri(),
		FRONTEND_URL: origin,
		SERVER_ADMIN_ACCESS_TOKEN: secret,
		RYOT_BASE_URL: service,
		SERVER_OIDC_CLIENT_ID: "test",
		SERVER_OIDC_ISSUER_URL: service,
		SERVER_OIDC_CLIENT_SECRET: secret,
		BILLING_SANDBOX_URL: service,
		UNKEY_SERVER_URL: service,
		UNKEY_ROOT_KEY: secret,
		UNKEY_API_ID: "test",
		POLAR_SANDBOX: "true",
		PADDLE_SANDBOX: "true",
		PADDLE_SERVER_TOKEN: secret,
		PADDLE_CLIENT_TOKEN: "test",
		POLAR_ACCESS_TOKEN: secret,
		PADDLE_WEBHOOK_SECRET_KEY: secret,
		POLAR_WEBHOOK_SECRET_KEY: secret,
		TURNSTILE_SITE_KEY: "test",
		TURNSTILE_SECRET_KEY: "test",
		SERVER_SMTP_MAILBOX: "no-reply@ryot.test",
		SERVER_SMTP_SERVER: "127.0.0.1",
		SERVER_SMTP_USER: "test",
		SERVER_SMTP_PASSWORD: secret,
		SERVER_SMTP_PORT: String(smtp.server.address().port),
		SERVER_SMTP_SECURE: "false",
	};
	async function restart() {
		await stop();
		child = spawn(process.execPath, [resolve("server.mjs")], {
			env,
			cwd,
			stdio: "inherit",
		});
		for (let i = 0; i < 100; i++) {
			if (child.exitCode !== null) throw new Error("Website exited");
			try {
				if ((await fetch(origin + "/health")).ok) return;
			} catch {}
			await wait(100);
		}
		throw new Error("Website failed to start");
	}
	await restart();
	const [{ id }] =
		await db`insert into customer(email,oidc_issuer_id) values('billing@ryot.test','test-oidc') returning id`;
	const key = createHmac("sha256", secret).update("website-auth").digest("hex");
	const cookie = await createCookie("WebsiteAuth", {
		secrets: [key],
	}).serialize(id);
	const account = (action, body) =>
		fetch(origin + "/me" + (action ?? ""), {
			headers: { Cookie: cookie.split(";")[0] },
			method: action ? "POST" : "GET",
			body,
		});
	async function send(provider, body, eventId = randomUUID()) {
		const ts = Math.floor(Date.now() / 1000);
		const paddle = provider === "paddle";
		const raw = JSON.stringify(
			paddle
				? { event_id: eventId, occurred_at: new Date().toISOString(), ...body }
				: body,
		);
		const signature = createHmac("sha256", secret)
			.update(paddle ? `${ts}:${raw}` : `${eventId}.${ts}.${raw}`)
			.digest(paddle ? "hex" : "base64");
		const headers = paddle
			? { "Paddle-Signature": `ts=${ts};h1=${signature}` }
			: {
					"webhook-id": eventId,
					"webhook-timestamp": String(ts),
					"webhook-signature": "v1," + signature,
				};
		return (
			await fetch(origin + "/" + provider + "-webhook", {
				method: "POST",
				body: raw,
				headers,
			})
		).status;
	}
	return { db, id, restart, states, account, send, messages, received };
}

test("Paddle Cloud and Polar Pro keep separate access, references and cancellation history", async (t) => {
	const { db, id, restart, states, account, send, messages, received } =
		await start(t);
	const updated = "2027-01-01T00:00:00Z";
	const periodEnd = "2027-02-01T00:00:00Z";
	const cloud = {
		id: "sub_cloud",
		customer_id: "ctm_cloud",
		updated_at: updated,
		status: "trialing",
		items: [{ price: { id: cloudPrice } }],
		current_billing_period: { ends_at: periodEnd },
	};
	const pro = {
		id: "sub_pro",
		customer_id: "polar_owner",
		created_at: updated,
		modified_at: updated,
		status: "active",
		product_id: proProduct,
		prices: [{ id: proPrice }],
		current_period_end: periodEnd,
		cancel_at_period_end: false,
	};
	states.set("/subscriptions/sub_cloud", { data: cloud });
	states.set("/v1/subscriptions/sub_pro", pro);
	const sale = {
		event_type: "transaction.completed",
		data: {
			id: "txn_cloud",
			items: [],
			payments: [],
			customer_id: cloud.customer_id,
			custom_data: { customerId: id },
			subscription_id: cloud.id,
			details: { tax_rates_used: [], line_items: [{ price_id: cloudPrice }] },
		},
	};
	const order = {
		type: "order.paid",
		data: {
			id: "order_pro",
			product_id: proProduct,
			subscription_id: pro.id,
			items: [{ product_price_id: proPrice }],
			customer: { id: pro.customer_id, external_id: id },
		},
	};
	assert.equal(await send("paddle", sale, "evt_cloud"), 200);
	assert.equal(await send("paddle", sale, "evt_cloud"), 200);
	assert.equal(
		(
			await account(
				"?intent=checkoutPaddle",
				new URLSearchParams({ priceId: cloudPrice }),
			)
		).status,
		409,
	);
	assert.equal(
		(
			await account(
				"?intent=checkoutPaddle",
				new URLSearchParams({ priceId: "pri_01kzgt9sztgq4jrd6sc408mbse" }),
			)
		).status,
		200,
	);
	assert.equal(await send("polar", order), 200);
	assert.equal(messages.length, 2);
	const [cloudRow, proRow] =
		await db`select * from customer_purchase order by product_type`;
	assert.equal(cloudRow.provider_subscription_id, cloud.id);
	assert.equal(proRow.provider_subscription_id, pro.id);
	assert.equal(cloudRow.is_trial, true);
	assert.equal(
		cloudRow.renew_on.toISOString(),
		new Date(periodEnd).toISOString(),
	);
	const html = await (await account()).text();
	assert.match(html, /Self-hosted Pro/);
	assert.match(html, /Ryot Cloud/);
	assert.equal(
		(await account("?intent=cancelSubscription&purchase=" + randomUUID()))
			.status,
		400,
	);
	assert.equal(
		(await account("?intent=cancelSubscription&purchase=" + proRow.id)).status,
		200,
	);
	assert.ok(
		received.some(
			(r) => r.method === "DELETE" && r.path === "/v1/subscriptions/sub_pro",
		),
	);
	pro.status = "canceled";
	pro.modified_at = "2027-01-04T00:00:00Z";
	assert.equal(
		await send("polar", {
			type: "subscription.revoked",
			data: { id: pro.id, customer: order.data.customer },
		}),
		200,
	);
	assert.equal(received.filter((r) => r.path === "/graphql").length, 1);
	assert.equal(
		received.filter((r) => r.path === "/v2/keys.updateKey").at(-1).body.enabled,
		false,
	);
	pro.status = "active";
	pro.modified_at = updated;
	assert.equal(await send("polar", order), 200);
	assert.ok(
		(
			await db`select cancelled_on from customer_purchase where id=${proRow.id}`
		)[0].cancelled_on,
	);
	pro.modified_at = "2027-01-05T00:00:00Z";
	assert.equal(
		await send("polar", {
			type: "subscription.active",
			data: { id: pro.id, customer: order.data.customer },
		}),
		200,
	);
	assert.equal(
		received.filter((r) => r.path === "/v2/keys.updateKey").at(-1).body.enabled,
		true,
	);
	cloud.status = "canceled";
	cloud.updated_at = "2027-01-07T00:00:00Z";
	await restart();
	for (let i = 0; i < 50; i++) {
		if (
			(
				await db`select cancelled_on from customer_purchase where id=${cloudRow.id}`
			)[0].cancelled_on
		)
			break;
		await wait(100);
	}
	const rows = await db`select * from customer_purchase order by product_type`;
	assert.ok(rows[0].cancelled_on);
	assert.equal(rows[1].cancelled_on, null);
	assert.equal(
		received.filter((r) => r.path === "/graphql").at(-1).body.variables.input
			.isDisabled,
		true,
	);
	assert.equal(
		received.filter((r) => r.path === "/v2/keys.updateKey").length,
		2,
	);
	assert.equal(messages.length, 2);
});

test("an unlinked Cloud purchase keeps access and holds checkout until reviewed", async (t) => {
	const { db, id, account, received } = await start(t);
	const [purchase] =
		await db`insert into customer_purchase(customer_id,product_type,plan_type,payment_provider) values(${id},'cloud','yearly','paddle') returning id`;
	assert.match(
		await (await account()).text(),
		/Contact support to manage this purchase/,
	);
	assert.equal(
		(await account("?intent=cancelSubscription&purchase=" + purchase.id))
			.status,
		400,
	);
	assert.equal(
		(
			await account(
				"?intent=checkoutPaddle",
				new URLSearchParams({ priceId: "pri_01kzgt9sztgq4jrd6sc408mbse" }),
			)
		).status,
		409,
	);
	assert.equal(received.length, 0);
});
