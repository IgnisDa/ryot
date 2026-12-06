import TicketNotificationEmail from "@ryot/transactional/emails/ticket-notification";
import { getActionIntent } from "@ryot/ts-utils";
import { and, asc, desc, eq, ne, sql } from "drizzle-orm";
import { data, redirect } from "react-router";
import { $path } from "safe-routes";
import { match } from "ts-pattern";
import { z } from "zod";
import {
	customers,
	type TTicketMessageAuthors,
	type TTicketStatuses,
	ticketMessages,
	tickets,
} from "~/drizzle/schema.server";
import { getDb, getServerVariables } from "./config.server";
import { contactEmail, getLoginUrl } from "./general";
import { getCustomerFromCookie, sendEmail } from "./utilities.server";

export const TICKET_BODY_MAX_LENGTH = 10000;
export const TICKET_SUBJECT_MAX_LENGTH = 120;
export const MAX_OPEN_TICKETS_PER_CUSTOMER = 3;

const ticketBodySchema = z
	.string()
	.trim()
	.min(1, "Message cannot be empty.")
	.max(TICKET_BODY_MAX_LENGTH, "Message is too long.");

export const ticketReplySchema = z.object({ body: ticketBodySchema });

export const newTicketSchema = z.object({
	body: ticketBodySchema,
	subject: z
		.string()
		.trim()
		.min(1, "Subject cannot be empty.")
		.max(TICKET_SUBJECT_MAX_LENGTH, "Subject is too long."),
});

class TicketActionError extends Error {}

export const runTicketAction = async (action: () => Promise<Response>) => {
	try {
		return await action();
	} catch (error) {
		if (!(error instanceof TicketActionError)) throw error;
		return data({ error: error.message }, { status: 400 });
	}
};

export const parseTicketForm = <T extends z.ZodType>(
	formData: FormData,
	schema: T,
) => {
	const result = schema.safeParse(Object.fromEntries(formData.entries()));
	if (!result.success)
		throw new TicketActionError(
			result.error.issues[0]?.message ?? "Invalid input.",
		);
	return result.data;
};

export const parseTicketNumber = (value: string) => {
	const ticketNumber = Number(value);
	if (!Number.isSafeInteger(ticketNumber) || ticketNumber <= 0)
		throw data({ error: "Ticket not found." }, { status: 404 });
	return ticketNumber;
};

const ticketColumns = {
	id: tickets.id,
	status: tickets.status,
	subject: tickets.subject,
	createdOn: tickets.createdOn,
	updatedOn: tickets.updatedOn,
	customerId: tickets.customerId,
	customerEmail: customers.email,
	ticketNumber: tickets.ticketNumber,
};

export type TicketSummary = Awaited<ReturnType<typeof listTickets>>[number];

export type TicketListFilter = "open" | "closed" | "all";

export const listTickets = async (input: {
	customerId?: string;
	filter?: TicketListFilter;
}) => {
	const priorityStatus: TTicketStatuses = input.customerId
		? "awaiting_customer"
		: "awaiting_support";
	const statusCondition = match(input.filter ?? "all")
		.with("all", () => undefined)
		.with("closed", () => eq(tickets.status, "closed"))
		.with("open", () => ne(tickets.status, "closed"))
		.exhaustive();
	return await getDb()
		.select(ticketColumns)
		.from(tickets)
		.innerJoin(customers, eq(customers.id, tickets.customerId))
		.where(
			and(
				statusCondition,
				input.customerId ? eq(tickets.customerId, input.customerId) : undefined,
			),
		)
		.orderBy(
			sql`case when ${tickets.status} = ${priorityStatus} then 0 else 1 end`,
			desc(tickets.updatedOn),
		);
};

export const getTicketThread = async (input: {
	ticketNumber: number;
	customerId?: string;
}) => {
	const [ticket] = await getDb()
		.select(ticketColumns)
		.from(tickets)
		.innerJoin(customers, eq(customers.id, tickets.customerId))
		.where(
			and(
				eq(tickets.ticketNumber, input.ticketNumber),
				input.customerId ? eq(tickets.customerId, input.customerId) : undefined,
			),
		);
	if (!ticket) throw data({ error: "Ticket not found." }, { status: 404 });
	const messages = await getDb()
		.select({
			id: ticketMessages.id,
			body: ticketMessages.body,
			author: ticketMessages.author,
			createdOn: ticketMessages.createdOn,
		})
		.from(ticketMessages)
		.where(eq(ticketMessages.ticketId, ticket.id))
		.orderBy(asc(ticketMessages.createdOn));
	return { ticket, messages };
};

type TicketForNotification = Pick<
	TicketSummary,
	"subject" | "ticketNumber" | "customerEmail"
>;

const getEmailSubject = (ticket: TicketForNotification) =>
	`[Ryot #${ticket.ticketNumber}] ${ticket.subject}`;

const notifyRecipient = async (input: {
	body: string;
	isNewTicket?: boolean;
	ticket: TicketForNotification;
	author: TTicketMessageAuthors;
}) => {
	const frontendUrl = getServerVariables().FRONTEND_URL;
	const ticketNumber = String(input.ticket.ticketNumber);
	const email = match(input.author)
		.with("customer", () => ({
			recipient: contactEmail,
			ticketUrl: `${frontendUrl}${$path("/admin/tickets/:ticketNumber", { ticketNumber })}`,
			headingText: input.isNewTicket
				? `New ticket #${ticketNumber}`
				: `Customer replied on ticket #${ticketNumber}`,
			intro: input.isNewTicket
				? `${input.ticket.customerEmail} opened “${input.ticket.subject}”.`
				: `${input.ticket.customerEmail} replied to “${input.ticket.subject}”.`,
		}))
		.with("support", () => ({
			recipient: input.ticket.customerEmail,
			headingText: `New reply on ticket #${ticketNumber}`,
			intro: `Ryot support replied to your ticket “${input.ticket.subject}”.`,
			ticketUrl: `${frontendUrl}${$path("/support/:ticketNumber", { ticketNumber })}`,
		}))
		.exhaustive();
	try {
		await sendEmail({
			recipient: email.recipient,
			subject: getEmailSubject(input.ticket),
			element: TicketNotificationEmail({ ...email, message: input.body }),
		});
	} catch (error) {
		console.error("Failed to send ticket notification:", {
			error,
			ticketNumber,
		});
	}
};

type Transaction = Parameters<
	Parameters<ReturnType<typeof getDb>["transaction"]>[0]
>[0];

const assertCanOpenTicket = async (tx: Transaction, customerId: string) => {
	await tx
		.select({ id: customers.id })
		.from(customers)
		.where(eq(customers.id, customerId))
		.for("update");
	const [openTickets] = await tx
		.select({ count: sql<number>`count(*)::int` })
		.from(tickets)
		.where(
			and(ne(tickets.status, "closed"), eq(tickets.customerId, customerId)),
		);
	if ((openTickets?.count ?? 0) >= MAX_OPEN_TICKETS_PER_CUSTOMER)
		throw new TicketActionError(
			`You can have at most ${MAX_OPEN_TICKETS_PER_CUSTOMER} open tickets. Please reply on an existing ticket or close one first.`,
		);
};

const lockTicketForReopen = async (input: {
	tx: Transaction;
	ticket: TicketSummary;
	author: TTicketMessageAuthors;
}) => {
	const [current] = await input.tx
		.select({ status: tickets.status })
		.from(tickets)
		.where(eq(tickets.id, input.ticket.id))
		.for("update");
	if (input.author === "customer" && current?.status === "closed")
		await assertCanOpenTicket(input.tx, input.ticket.customerId);
};

export const createTicket = async (input: {
	body: string;
	subject: string;
	customer: { id: string; email: string };
}) => {
	const ticket = await getDb().transaction(async (tx) => {
		await assertCanOpenTicket(tx, input.customer.id);
		const [created] = await tx
			.insert(tickets)
			.values({ subject: input.subject, customerId: input.customer.id })
			.returning({ id: tickets.id, ticketNumber: tickets.ticketNumber });
		if (!created) throw new Error("Failed to create ticket");
		await tx
			.insert(ticketMessages)
			.values({ ticketId: created.id, body: input.body, author: "customer" });
		return created;
	});
	await notifyRecipient({
		body: input.body,
		isNewTicket: true,
		author: "customer",
		ticket: {
			subject: input.subject,
			ticketNumber: ticket.ticketNumber,
			customerEmail: input.customer.email,
		},
	});
	return ticket;
};

export const addTicketMessage = async (input: {
	body: string;
	ticket: TicketSummary;
	author: TTicketMessageAuthors;
}) => {
	const status = match(input.author)
		.returnType<TTicketStatuses>()
		.with("customer", () => "awaiting_support")
		.with("support", () => "awaiting_customer")
		.exhaustive();
	await getDb().transaction(async (tx) => {
		await lockTicketForReopen({ ...input, tx });
		await tx.insert(ticketMessages).values({
			body: input.body,
			author: input.author,
			ticketId: input.ticket.id,
		});
		await tx
			.update(tickets)
			.set({ status, updatedOn: new Date() })
			.where(eq(tickets.id, input.ticket.id));
	});
	await notifyRecipient(input);
};

export const setTicketClosed = async (input: {
	closed: boolean;
	ticket: TicketSummary;
	author: TTicketMessageAuthors;
}) => {
	await getDb().transaction(async (tx) => {
		if (!input.closed) await lockTicketForReopen({ ...input, tx });
		await tx
			.update(tickets)
			.set({
				updatedOn: new Date(),
				status: input.closed ? "closed" : "awaiting_support",
			})
			.where(eq(tickets.id, input.ticket.id));
	});
};

export const requireCustomer = async (request: Request) => {
	const customer = await getCustomerFromCookie(request);
	if (customer) return customer;
	const url = new URL(request.url);
	throw redirect(getLoginUrl(url.pathname + url.search));
};

export const handleTicketThreadAction = (input: {
	request: Request;
	ticket: TicketSummary;
	author: TTicketMessageAuthors;
}) =>
	runTicketAction(async () => {
		const intent = getActionIntent(input.request);
		await match(intent)
			.with("reply", async () => {
				const formData = await input.request.formData();
				const { body } = parseTicketForm(formData, ticketReplySchema);
				await addTicketMessage({ ...input, body });
			})
			.with("close", "reopen", async (value) => {
				const closed = value === "close";
				await setTicketClosed({ ...input, closed });
			})
			.otherwise(() => {
				throw new TicketActionError("Unknown action.");
			});
		return redirect(new URL(input.request.url).pathname);
	});
