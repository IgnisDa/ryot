import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { start } from "./billing-harness.mjs";

const revokedAt = "2027-01-03T00:00:00Z";

test("a signed Paddle cancellation suspends only the linked plan until the provider confirms it", async (t) => {
	const { db, cloud, states, send, sale, order, received } = await start(t);
	assert.equal(await send("paddle", sale), 200);
	assert.equal(await send("polar", order), 200);
	const path = `/subscriptions/${cloud.id}`;
	states.delete(path);
	const cancel = {
		event_type: "subscription.canceled",
		data: { ...cloud, status: "canceled", updated_at: revokedAt },
	};
	assert.equal(await send("paddle", cancel, "cancel_cloud"), 200);
	assert.equal(await send("paddle", cancel, "cancel_cloud"), 200);
	const writes = received.filter((r) => r.body?.query?.includes("updateUser"));
	assert.equal(writes.length, 1);
	assert.equal(writes[0].body.variables.input.isDisabled, true);
	assert.equal(
		received.some((r) => r.path === "/v2/keys.updateKey"),
		false,
	);
	const [row] =
		await db`select * from customer_purchase where product_type='cloud'`;
	assert.equal(row.is_suspended, true);
	assert.equal(row.cancelled_on, null);
	states.set(path, { data: cloud });
	assert.equal(await send("paddle", sale), 200);
	assert.equal(received.filter((r) => r.path === "/graphql").length, 2);
	states.set(path, { data: cancel.data });
	assert.equal(await send("paddle", cancel), 200);
	assert.ok(
		(await db`select cancelled_on from customer_purchase where id=${row.id}`)[0]
			.cancelled_on,
	);
});

test("Polar only suspends access for a fresh revocation of the linked subscription and can restore it", async (t) => {
	const { db, pro, order, states, received, send, restart, account } =
		await start(t);
	assert.equal(await send("polar", order), 200);
	const path = `/v1/subscriptions/${pro.id}`;
	states.delete(path);
	const revoked = {
		type: "subscription.revoked",
		data: {
			...pro,
			customer: order.data.customer,
			status: "unpaid",
			modified_at: revokedAt,
		},
	};
	assert.equal(
		await send("polar", { ...revoked, type: "subscription.canceled" }),
		503,
	);
	assert.equal(
		await send("polar", { ...revoked, data: { ...revoked.data, id: "other" } }),
		503,
	);
	assert.equal(
		received.some((r) => r.path === "/v2/keys.updateKey"),
		false,
	);
	assert.equal(await send("polar", revoked), 200);
	assert.equal(received.at(-1).body.enabled, false);
	assert.equal((await account("?intent=regenerateUnkeyKey")).status, 403);
	pro.modified_at = "2027-01-04T00:00:00Z";
	states.set(path, pro);
	await restart();
	for (let i = 0; i < 50; i++) {
		if (!(await db`select * from customer_purchase where is_suspended`).length)
			break;
		await wait(100);
	}
	states.delete(path);
	assert.equal(await send("polar", revoked), 200);
	assert.deepEqual(
		received
			.filter((r) => r.path === "/v2/keys.updateKey")
			.map((r) => r.body.enabled),
		[false, true],
	);
});
