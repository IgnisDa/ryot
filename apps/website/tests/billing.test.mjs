import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { cloudPrice, proPrice, start } from "./billing-harness.mjs";

test("Paddle Cloud and Polar Pro keep separate access, references and cancellation history", async (t) => {
	const {
		db,
		restart,
		account,
		send,
		messages,
		received,
		cloud,
		pro,
		sale,
		order,
		updated,
		periodEnd,
	} = await start(t);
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
		(await account(`?intent=cancelSubscription&purchase=${randomUUID()}`))
			.status,
		400,
	);
	assert.equal(
		(await account(`?intent=cancelSubscription&purchase=${proRow.id}`)).status,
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
		(await account(`?intent=cancelSubscription&purchase=${purchase.id}`))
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

test("a manual lifetime Pro purchase keeps its key and allows only Cloud checkout", async (t) => {
	const { db, id, account, restart, received } = await start(t);
	await db`update customer set unkey_key_id='key_manual' where id=${id}`;
	await db`insert into customer_purchase(customer_id,product_type,plan_type,is_grant) values(${id},'self_hosted','lifetime',true)`;
	await assert.rejects(
		db`update customer_purchase set plan_type='monthly' where customer_id=${id}`,
		{ code: "23514" },
	);
	await assert.rejects(
		db`update customer_purchase set payment_provider='paddle' where customer_id=${id}`,
		{ code: "23514" },
	);
	await restart();
	const html = await (await account()).text();
	assert.match(html, /Self-hosted Pro/);
	assert.doesNotMatch(html, /Contact support to manage this purchase/);
	assert.equal(received.length, 0);
	const checkout = (priceId) =>
		account("?intent=checkoutPaddle", new URLSearchParams({ priceId }));
	assert.equal((await checkout("pri_01kzgt9sztgq4jrd6sc408mbse")).status, 409);
	assert.equal((await checkout(cloudPrice)).status, 200);
	const [customer] = await db`select unkey_key_id from customer where id=${id}`;
	assert.equal(customer.unkey_key_id, "key_manual");
});

test("two Paddle tabs reuse one transaction across plan changes and restarts", async (t) => {
	const { db, id, states, account, received, restart, send, sale } =
		await start(t);
	const checkout = (priceId) =>
		account("?intent=checkoutPaddle", new URLSearchParams({ priceId }));
	const tabs = await Promise.all([checkout(cloudPrice), checkout(cloudPrice)]);
	assert.deepEqual(
		tabs.map((r) => r.status),
		[200, 200],
	);
	const [reservation] = await db`select * from checkout_session`;
	for (const response of tabs)
		assert.ok((await response.text()).includes(reservation.id));
	assert.equal(received.filter((r) => r.path === "/transactions").length, 1);
	assert.deepEqual(received[0].body.custom_data, { customerId: id });
	await restart();
	assert.equal((await checkout("pri_01kzgt5r9rwatck1yrk58v79fg")).status, 200);
	const transaction = states.get(`/transactions/${reservation.id}`).data;
	assert.equal(transaction.items[0].price.id, "pri_01kzgt5r9rwatck1yrk58v79fg");
	transaction.status = "paid";
	assert.equal((await checkout(cloudPrice)).status, 409);
	assert.equal(received.filter((r) => r.path === "/transactions").length, 1);
	assert.equal((await checkout("pri_01kzgt9sztgq4jrd6sc408mbse")).status, 200);
	sale.data.id = reservation.id;
	assert.equal(await send("paddle", sale), 200);
	const rows = await db`select product_type from checkout_session`;
	assert.deepEqual(
		rows.map((r) => r.product_type),
		["self_hosted"],
	);
});

test("Polar reuses open checkouts and only replaces an expired session", async (t) => {
	const { db, id, account, received, states, order, send } = await start(t);
	await db`update customer set payment_provider='polar'`;
	const checkout = (priceId) =>
		account("?intent=checkoutPolar", new URLSearchParams({ priceId }));
	const [first, second] = await Promise.all([
		checkout(proPrice),
		checkout(proPrice),
	]);
	assert.equal(first.status, 302);
	const location = first.headers.get("location");
	assert.equal(second.headers.get("location"), location);
	assert.equal(received.filter((r) => r.method === "POST").length, 1);
	assert.equal(received[0].body.customer_id, undefined);
	assert.equal(received[0].body.external_customer_id, id);
	const page = await (await account()).text();
	assert.match(page, /Self-hosted<\/button>/);
	assert.doesNotMatch(page, /Purchase in progress/);
	const [reservation] = await db`select * from checkout_session`;
	assert.equal(
		(await checkout("75cc7231-07f6-444c-ba54-682bac22b6c7")).headers.get(
			"location",
		),
		location,
	);
	await db`update customer set polar_customer_id=${order.data.customer.id}, email='changed@ryot.test'`;
	states.get(`/v1/checkouts/${reservation.id}`).status = "expired";
	const next = await checkout(proPrice);
	assert.equal(next.status, 302);
	assert.notEqual(next.headers.get("location"), location);
	const request = received.at(-1).body;
	assert.equal(request.customer_id, order.data.customer.id);
	assert.equal(request.customer_email, "changed@ryot.test");
	const [replacement] = await db`select * from checkout_session`;
	states.get(`/v1/checkouts/${replacement.id}`).status = "succeeded";
	assert.equal((await checkout(proPrice)).status, 409);
	assert.equal(received.filter((r) => r.method === "POST").length, 2);
	order.data.checkout_id = replacement.id;
	order.data.customer.external_id = null;
	assert.equal(await send("polar", order), 200);
	assert.equal((await db`select * from checkout_session`).length, 0);
});

test("a cancellation settles an interrupted first order with or without a Cloud user", async (t) => {
	const { db, states, received, send, failures, sale, cloud, messages } =
		await start(t);
	failures.add("graphql");
	assert.equal(await send("paddle", sale, "failed_registration"), 503);
	cloud.status = "canceled";
	assert.equal(await send("paddle", sale, "failed_registration"), 200);
	assert.equal(received.filter((r) => r.path === "/graphql").length, 1);
	assert.equal(
		(await db`select * from billing_event where completed_on is null`).length,
		0,
	);
	const other = { ...cloud, id: "sub_next", status: "active" };
	states.set("/subscriptions/sub_next", { data: other });
	sale.data.id = "txn_next";
	sale.data.subscription_id = other.id;
	failures.add("smtp");
	assert.equal(await send("paddle", sale, "failed_email"), 503);
	other.status = "canceled";
	assert.equal(
		await send("paddle", { event_type: "subscription.canceled", data: other }),
		200,
	);
	const update = received.filter((r) => r.path === "/graphql").at(-1).body
		.variables.input;
	assert.equal(update.userId, "cloud-user");
	assert.equal(update.isDisabled, true);
	assert.equal(
		(await db`select * from billing_event where completed_on is null`).length,
		0,
	);
	assert.equal(messages.length, 0);
	assert.equal(await send("paddle", sale, "failed_email"), 200);
});

test("a pending access change is repaired even when the subscription matches the original row", async (t) => {
	const { db, received, send, sale, cloud } = await start(t);
	assert.equal(await send("paddle", sale), 200);
	await db`create function reject_write() returns trigger as $$ begin raise exception 'interrupted purchase write'; end $$ language plpgsql`;
	await db`create trigger reject_write before update on customer_purchase for each row execute function reject_write()`;
	cloud.status = "paused";
	const event = { event_type: "subscription.paused", data: cloud };
	assert.equal(await send("paddle", event, "interrupted_pause"), 503);
	await db`drop trigger reject_write on customer_purchase`;
	cloud.status = "trialing";
	assert.equal(await send("paddle", event, "interrupted_pause"), 200);
	assert.equal(await send("paddle", sale), 200);
	assert.deepEqual(
		received
			.filter((r) => r.body?.query?.includes("updateUser"))
			.map((r) => r.body.variables.input.isDisabled),
		[true, false],
	);
	assert.equal(
		(await db`select * from billing_event where completed_on is null`).length,
		0,
	);
});

test("failed notices refresh Cloud password links and preserve the original Pro key and expiry", async (t) => {
	const { db, send, failures, messages, received, sale, pro, order, account } =
		await start(t);
	await db`update customer set oidc_issuer_id=null`;
	failures.add("smtp");
	assert.equal(await send("paddle", sale, "cloud_notice"), 503);
	assert.equal(await send("paddle", sale, "cloud_notice"), 200);
	assert.equal(
		received.filter((r) => r.body?.query?.includes("registerUser")).length,
		1,
	);
	assert.match(messages[0], /setup\/2/);
	assert.doesNotMatch(messages[0], /setup\/1/);
	pro.cancel_at_period_end = true;
	pro.ends_at = "2027-01-20T00:00:00Z";
	failures.add("smtp");
	assert.equal(await send("polar", order, "pro_notice"), 503);
	assert.match(await (await account()).text(), /Purchase in progress/);
	const [pending] =
		await db`select encrypted_key from billing_event where id='pro_notice'`;
	assert.ok(
		pending.encrypted_key && !pending.encrypted_key.includes("test-key"),
	);
	assert.equal(await send("polar", order, "pro_notice"), 200);
	assert.match(messages[1], /test-key-1/);
	assert.equal(
		received.filter((r) => r.path === "/v2/keys.createKey").length,
		1,
	);
	assert.equal((await account("?intent=regenerateUnkeyKey")).status, 200);
	assert.match(messages[2], /test-key-2/);
	for (const message of messages.slice(1))
		assert.doesNotMatch(message, /will renew/);
	for (const call of received.filter((r) => r.path === "/v2/keys.createKey"))
		assert.equal(call.body.meta.expiry, "2027-01-27");
	assert.equal(
		(await db`select * from billing_event where encrypted_key is not null`)
			.length,
		0,
	);
});

test("startup restores missed recoveries for suspended plans without a health request", async (t) => {
	const { db, received, send, sale, order, pro, cloud, restart, account } =
		await start(t);
	assert.equal(await send("paddle", sale), 200);
	assert.equal(await send("polar", order), 200);
	pro.status = "past_due";
	cloud.status = "paused";
	assert.equal(await send("polar", order), 200);
	assert.equal(await send("paddle", sale), 200);
	assert.equal(
		(
			await db`select * from customer_purchase where is_suspended and cancelled_on is null`
		).length,
		2,
	);
	assert.equal((await account("?intent=regenerateUnkeyKey")).status, 403);
	const page = await (await account()).text();
	assert.match(page, /Access is suspended/);
	assert.doesNotMatch(page, /Regenerate Pro key/);
	pro.status = cloud.status = "active";
	await restart();
	for (let i = 0; i < 50; i++) {
		if (!(await db`select * from customer_purchase where is_suspended`).length)
			break;
		await wait(100);
	}
	assert.equal(
		(await db`select * from customer_purchase where is_suspended`).length,
		0,
	);
	assert.deepEqual(
		received
			.filter((r) => r.path === "/v2/keys.updateKey")
			.map((r) => r.body.enabled),
		[false, true],
	);
	assert.deepEqual(
		received
			.filter((r) => r.body?.query?.includes("updateUser"))
			.map((r) => r.body.variables.input.isDisabled),
		[true, false],
	);
});

test("revocation waits for key rotation and disables the replacement", async (t) => {
	const { db, delay, received, account, pro, order, send } = await start(t);
	assert.equal(await send("polar", order), 200);
	const creation = delay("/v2/keys.createKey");
	const rotation = account("?intent=regenerateUnkeyKey");
	await creation.started;
	pro.status = "canceled";
	const cancellation = send("polar", {
		type: "subscription.revoked",
		data: { id: pro.id, customer: order.data.customer },
	});
	try {
		for (let i = 0; i < 100; i++) {
			if (
				(
					await db`select 1 from pg_locks where locktype='advisory' and not granted`
				).length
			)
				break;
			await wait(20);
		}
		assert.equal(
			(
				await db`select 1 from pg_locks where locktype='advisory' and not granted`
			).length,
			1,
		);
	} finally {
		creation.finish();
	}
	assert.equal((await rotation).status, 200);
	assert.equal(await cancellation, 200);
	const disabled = received.filter(
		(r) => r.path === "/v2/keys.updateKey" && !r.body.enabled,
	);
	assert.deepEqual(
		disabled.map((r) => r.body.keyId),
		["pro-key-1", "pro-key-2"],
	);
	assert.equal((await account("?intent=regenerateUnkeyKey")).status, 403);
	assert.ok(
		(await db`select cancelled_on from customer_purchase`)[0].cancelled_on,
	);
});

test("the local billing test port requires sandbox mode and cannot contain a remote host", async (t) => {
	const { restart, received } = await start(t);
	await assert.rejects(
		restart({ BILLING_TEST_PORT: "http://remote.invalid" }),
		/Website exited/,
	);
	await assert.rejects(restart({ POLAR_SANDBOX: "false" }), /Website exited/);
	assert.equal(received.length, 0);
});

test("startup revokes an unfinished Pro order even if the original webhook is never retried", async (t) => {
	const { db, restart, received, failures, pro, send, order, messages } =
		await start(t);
	failures.add("smtp");
	assert.equal(await send("polar", order, "undelivered"), 503);
	assert.equal((await db`select * from customer_purchase`).length, 0);
	pro.status = "canceled";
	await restart();
	for (let i = 0; i < 50; i++) {
		if (
			(
				await db`select completed_on from billing_event where id='undelivered'`
			)[0].completed_on
		)
			break;
		await wait(100);
	}
	const [event] = await db`select * from billing_event where id='undelivered'`;
	assert.ok(event.completed_on);
	assert.equal(event.encrypted_key, null);
	assert.equal(event.pending, null);
	assert.equal(messages.length, 0);
	const access = received.filter((r) => r.path === "/v2/keys.updateKey");
	assert.equal(access.length, 1);
	assert.equal(access[0].body.keyId, "pro-key-1");
	assert.equal(access[0].body.enabled, false);
});

for (const status of ["trial_ended", "incomplete", "incomplete_expired"]) {
	test(`Polar disables trial access on ${status}`, async (t) => {
		const { send, pro, order, received, account } = await start(t);
		pro.status = "trialing";
		assert.equal(await send("polar", order), 200);
		pro.status = status;
		assert.equal(
			await send("polar", {
				type: "subscription.updated",
				data: { id: pro.id, customer: order.data.customer },
			}),
			200,
		);
		const update = received.at(-1);
		assert.equal(update.path, "/v2/keys.updateKey");
		assert.equal(update.body.enabled, false);
		assert.equal((await account("?intent=regenerateUnkeyKey")).status, 403);
	});
}

test("a pending payment explains why the Pro key was not replaced", async (t) => {
	const { id, db, send, order, account, received } = await start(t);
	assert.equal(await send("polar", order), 200);
	await db`insert into billing_event(id,provider,customer_id,product_type) values('renewal','polar',${id},'self_hosted')`;
	const count = received.length;
	const response = await account("?intent=regenerateUnkeyKey");
	assert.equal(response.status, 403);
	assert.match(
		await response.text(),
		/role="alert">Your Pro purchase is being updated/,
	);
	assert.equal(received.length, count);
});
