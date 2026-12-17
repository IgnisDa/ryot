import { expect, test } from "bun:test";

import { findPaymentPlan, getActivePaymentCatalog } from "./catalog";

test("resolves legacy prices when fulfilling renewals while only active prices appear in checkout", () => {
	const legacyPrice = "pri_01j3jhddt6kejw8b03qb0480n6";
	expect(
		findPaymentPlan("paddle", "production", (_, price) => price.priceId === legacyPrice),
	).toMatchObject({ planType: "monthly", productType: "cloud" });
	expect(
		getActivePaymentCatalog("paddle", "production").flatMap((product) =>
			product.prices.map((price) => price.priceId),
		),
	).not.toContain(legacyPrice);
});
