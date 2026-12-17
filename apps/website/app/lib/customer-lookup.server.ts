import { eq, type InferSelectModel } from "drizzle-orm";
import { customers } from "~/drizzle/schema.server";
import { getDb } from "~/lib/config.server";

type Customer = InferSelectModel<typeof customers>;

export async function findCustomerByField(
	field: keyof typeof customers.$inferSelect,
	value: string,
): Promise<Customer | undefined> {
	return await getDb().query.customers.findFirst({
		where: eq(customers[field], value),
	});
}

export async function findCustomerByPolarId(polarCustomerId: string) {
	return findCustomerByField("polarCustomerId", polarCustomerId);
}

export async function findCustomerByPaddleId(paddleCustomerId: string) {
	return findCustomerByField("paddleCustomerId", paddleCustomerId);
}

export async function findCustomerById(customerId: string) {
	return findCustomerByField("id", customerId);
}
