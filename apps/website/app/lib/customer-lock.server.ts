import { memoize } from "@ryot/ts-utils";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import type { customers } from "~/drizzle/schema.server";
import { getServerVariables } from "./config.server";
import { findCustomerById } from "./customer-lookup.server";

const getLocks = memoize(() =>
	drizzle(postgres(getServerVariables().DATABASE_URL, { max: 4 })),
);

export function withCustomerLock<T>(
	customerId: string,
	work: (customer: typeof customers.$inferSelect) => Promise<T>,
) {
	return getLocks().transaction(async (tx) => {
		await tx.execute(
			sql`select pg_advisory_xact_lock(hashtextextended(${customerId},0))`,
		);
		const customer = await findCustomerById(customerId);
		if (!customer) throw new Error("Missing customer");
		return work(customer);
	});
}
