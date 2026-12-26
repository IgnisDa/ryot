import { isNull, sql } from "drizzle-orm";
import {
	bigint,
	boolean,
	check,
	index,
	jsonb,
	pgEnum,
	pgSequence,
	pgTable,
	primaryKey,
	text,
	timestamp,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";
import { z } from "zod";

import type { PaymentEvent } from "../features/billing/purchase";

export const productTypes = pgEnum("product_type", ["cloud", "self_hosted"]);

export const ProductTypes = z.enum(productTypes.enumValues);

export type TProductTypes = z.infer<typeof ProductTypes>;

export const planTypes = pgEnum("plan_type", ["free", "monthly", "yearly", "lifetime"]);

export const PlanTypes = z.enum(planTypes.enumValues);

export type TPlanTypes = z.infer<typeof PlanTypes>;

export const paymentProviders = pgEnum("payment_provider", ["paddle", "polar"]);

export const PaymentProviders = z.enum(paymentProviders.enumValues);

export type TPaymentProviders = z.infer<typeof PaymentProviders>;

export const customer = pgTable("customer", {
	unkeyKeyId: text("unkey_key_id"),
	email: text("email").notNull().unique(),
	deletingUserId: text("deleting_user_id"),
	ryotUserId: text("ryot_user_id").unique(),
	proKeyHash: text("pro_key_hash").unique(),
	deletionOperation: text("deletion_operation"),
	oidcIssuerId: text("oidc_issuer_id").unique(),
	polarCustomerId: text("polar_customer_id").unique(),
	id: uuid("id").notNull().primaryKey().defaultRandom(),
	paddleCustomerId: text("paddle_customer_id").unique(),
	deletionCancelled: boolean("deletion_cancelled").default(false).notNull(),
	proKeyVerifiedOn: timestamp("pro_key_verified_on", { withTimezone: true }),
	paymentProvider: paymentProviders("payment_provider").notNull().default("paddle"),
	createdOn: timestamp("created_on", { withTimezone: true }).defaultNow().notNull(),
});

export const ticketNumberSequence = pgSequence("ticket_number_seq", { startWith: 1, increment: 1 });

export const contactSubmission = pgTable("contact_submission", {
	isSpam: boolean("is_spam"),
	email: text("email").notNull(),
	message: text("message").notNull(),
	// DEV: This field is present for administration purposes and not intended to be used
	// by the application itself. Please do not remove it.
	isAddressed: boolean("is_addressed"),
	id: uuid("id").defaultRandom().primaryKey(),
	createdAt: timestamp("created_at").defaultNow().notNull(),
	ticketNumber: bigint("ticket_number", { mode: "bigint" }),
});

export const deletionNotice = pgTable("deletion_notice", {
	recipient: text("recipient").notNull(),
	id: uuid("id").defaultRandom().primaryKey(),
	createdOn: timestamp("created_on", { withTimezone: true }).defaultNow().notNull(),
});

export const ticketProducts = pgEnum("ticket_product", [...productTypes.enumValues, "general"]);

export const ticketStatuses = pgEnum("ticket_status", [
	"awaiting_support",
	"awaiting_customer",
	"closed",
]);

export type TTicketStatuses = (typeof ticketStatuses.enumValues)[number];

export const ticketMessageAuthors = pgEnum("ticket_message_author", ["customer", "support"]);

export type TTicketMessageAuthors = (typeof ticketMessageAuthors.enumValues)[number];

export const ticket = pgTable(
	"ticket",
	{
		subject: text("subject").notNull(),
		id: uuid("id").notNull().primaryKey().defaultRandom(),
		status: ticketStatuses("status").notNull().default("awaiting_support"),
		productType: ticketProducts("product_type").notNull().default("general"),
		customerId: uuid("customer_id")
			.notNull()
			.references(() => customer.id),
		createdOn: timestamp("created_on", { withTimezone: true }).defaultNow().notNull(),
		updatedOn: timestamp("updated_on", { withTimezone: true }).defaultNow().notNull(),
		ticketNumber: bigint("ticket_number", { mode: "number" })
			.notNull()
			.unique()
			.default(sql`nextval('ticket_number_seq')`),
	},
	(table) => [
		index("ticket_customer_id_idx").on(table.customerId),
		index("ticket_status_updated_on_idx").on(table.status, table.updatedOn),
	],
);

export const ticketMessage = pgTable(
	"ticket_message",
	{
		body: text("body").notNull(),
		author: ticketMessageAuthors("author").notNull(),
		id: uuid("id").notNull().primaryKey().defaultRandom(),
		createdOn: timestamp("created_on", { withTimezone: true }).defaultNow().notNull(),
		ticketId: uuid("ticket_id")
			.notNull()
			.references(() => ticket.id, { onDelete: "cascade" }),
	},
	(table) => [index("ticket_message_ticket_id_idx").on(table.ticketId)],
);

export const customerPurchase = pgTable(
	"customer_purchase",
	{
		planType: planTypes("plan_type").notNull(),
		providerPriceId: text("provider_price_id"),
		providerOrderId: text("provider_order_id"),
		providerProductId: text("provider_product_id"),
		productType: productTypes("product_type").notNull(),
		endsOn: timestamp("ends_on", { withTimezone: true }),
		retired: boolean("retired").default(false).notNull(),
		isGrant: boolean("is_grant").default(false).notNull(),
		isTrial: boolean("is_trial").default(false).notNull(),
		paymentProvider: paymentProviders("payment_provider"),
		id: uuid("id").notNull().primaryKey().defaultRandom(),
		renewOn: timestamp("renew_on", { withTimezone: true }),
		providerSubscriptionId: text("provider_subscription_id"),
		isSuspended: boolean("is_suspended").default(false).notNull(),
		cancelledOn: timestamp("cancelled_on", { withTimezone: true }),
		providerUpdatedOn: timestamp("provider_updated_on", { withTimezone: true }),
		customerId: uuid("customer_id")
			.notNull()
			.references(() => customer.id),
		createdOn: timestamp("created_on", { withTimezone: true }).defaultNow().notNull(),
		updatedOn: timestamp("updated_on", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		check(
			"customer_purchase_lifetime_grant",
			sql`not ${table.isGrant} or (
				${table.planType} = 'lifetime'
				and ${table.renewOn} is null and ${table.paymentProvider} is null
				and ${table.providerPriceId} is null and ${table.providerProductId} is null
			)`,
		),
		check(
			"customer_purchase_open_reference",
			sql`${table.cancelledOn} is not null or ${table.isGrant}
				or ${table.providerSubscriptionId} is not null or ${table.providerOrderId} is not null`,
		),
		check(
			"customer_purchase_reference",
			sql`(
            ${table.providerSubscriptionId} is null or (
                ${table.paymentProvider} is not null and ${table.planType} in ('monthly','yearly')
                and length(${table.providerSubscriptionId}) > 0
            )) and (
            ${table.providerOrderId} is null or (
                ${table.paymentProvider} is not null and ${table.planType} = 'lifetime'
                and length(${table.providerOrderId}) > 0
            ))`,
		),
		uniqueIndex("customer_purchase_active_product")
			.on(table.customerId, table.productType)
			.where(isNull(table.cancelledOn)),
		uniqueIndex("customer_purchase_subscription").on(
			table.paymentProvider,
			table.providerSubscriptionId,
		),
		uniqueIndex("customer_purchase_order").on(table.paymentProvider, table.providerOrderId),
		index("customer_purchase_customer_id_idx").on(table.customerId),
		index("customer_purchase_provider_lookup_idx").on(
			table.paymentProvider,
			table.providerPriceId,
			table.providerProductId,
			table.cancelledOn,
		),
	],
);

export const billingEvent = pgTable(
	"billing_event",
	{
		id: text("id").notNull(),
		notice: text("encrypted_key"),
		pending: jsonb("pending").$type<PaymentEvent>(),
		provider: paymentProviders("provider").notNull(),
		productType: productTypes("product_type").notNull(),
		provisioningRequestId: uuid("provisioning_request_id"),
		notifiedOn: timestamp("notified_on", { withTimezone: true }),
		completedOn: timestamp("completed_on", { withTimezone: true }),
		customerId: uuid("customer_id")
			.notNull()
			.references(() => customer.id),
		createdOn: timestamp("created_on", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.provider, table.id] }),
		uniqueIndex("billing_event_pending_customer_idx")
			.on(table.customerId, table.productType)
			.where(isNull(table.completedOn)),
	],
);

export const checkoutSession = pgTable(
	"checkout_session",
	{
		id: text("id").notNull(),
		provider: paymentProviders("provider").notNull(),
		productType: productTypes("product_type").notNull(),
		customerId: uuid("customer_id")
			.notNull()
			.references(() => customer.id),
	},
	(table) => [primaryKey({ columns: [table.customerId, table.productType] })],
);

export const responseReport = pgTable("response_report", {
	excerpt: text(),
	outcome: text(),
	explanation: text(),
	reason: text().notNull(),
	id: uuid().primaryKey().defaultRandom(),
	created: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
export const responseReportTotal = pgTable(
	"response_report_total",
	{
		reason: text().notNull(),
		outcome: text().notNull(),
		total: bigint({ mode: "number" }).notNull(),
	},
	(t) => [primaryKey({ columns: [t.reason, t.outcome] })],
);
