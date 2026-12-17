import type { ProKeyVerification } from "@ryot-io/instance-contract/pro-key";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { eq } from "drizzle-orm";
import { DateTime, Effect, Option } from "effect";
import { SecureRandom } from "effect/crypto";

import { customer } from "~/drizzle/schema.server";
import { getDb } from "~/server/config.server";
import { fromPromise } from "~/server/effect.server";

import { gracePeriodDays } from "./renewal";

const hashProKey = (key: string) => sha256Hex(key);

export const issueProKey = Effect.gen(function* () {
	const random = yield* SecureRandom.SecureRandom;
	const key = `ryot_pro_${Buffer.from(yield* random.randomBytes(32)).toString("hex")}`;
	return { key, hash: hashProKey(key) };
});

export const verifyIssuedProKey = Effect.fn(function* (key: string) {
	const db = getDb();
	const owner = yield* fromPromise(() =>
		db.query.customer.findFirst({ columns: { id: true }, where: { proKeyHash: hashProKey(key) } }),
	);
	if (!owner) {
		return Option.none<typeof ProKeyVerification.Type>();
	}
	const now = yield* DateTime.nowAsDate;
	yield* fromPromise(() =>
		db.update(customer).set({ proKeyVerifiedOn: now }).where(eq(customer.id, owner.id)),
	);
	const active = yield* fromPromise(() =>
		db.query.customerPurchase.findFirst({
			where: {
				isSuspended: false,
				customerId: owner.id,
				productType: "self_hosted",
				cancelledOn: { isNull: true },
			},
		}),
	);
	if (!active) {
		return Option.some<typeof ProKeyVerification.Type>({ valid: false });
	}
	return Option.some<typeof ProKeyVerification.Type>({
		valid: true,
		expiry: active.renewOn
			? DateTime.add(DateTime.fromDateUnsafe(active.renewOn), { days: gracePeriodDays })
			: undefined,
	});
});
