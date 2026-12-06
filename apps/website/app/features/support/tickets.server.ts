import TicketNotificationEmail from "@ryot-app/email-templates/emails/ticket-notification";
import { and, asc, desc, eq, ne, sql } from "drizzle-orm";
import { Effect, Schema } from "effect";
import { data, redirect } from "react-router";
import { $path } from "safe-routes";
import { match } from "ts-pattern";
import { z } from "zod";

import {
	customer,
	ticket,
	ticketMessage,
	type TTicketMessageAuthors,
	type TTicketStatuses,
} from "~/drizzle/schema.server";
import { getCustomerFromCookie } from "~/features/account/session.server";
import { contactEmail, getLoginUrl } from "~/lib/general";
import { getDb, getServerVariables } from "~/server/config.server";
import { fromPromise, WebsiteFailure } from "~/server/effect.server";
import { getActionIntent } from "~/server/forms.server";
import { sendEmail } from "~/server/mail.server";

import { requireAdmin } from "./admin-session.server";
import { ticketBodyMaxLength, ticketSubjectMaxLength } from "./limits";

const maxOpenTicketsPerCustomer = 3;

export class TicketInputError extends Schema.TaggedError<
	TicketInputError,
	{ readonly brand: unique symbol }
>()("TicketInputError", { reason: Schema.String }) {}

const ticketBodySchema = z
	.string()
	.trim()
	.min(1, "Message cannot be empty.")
	.max(ticketBodyMaxLength, "Message is too long.");

const ticketReplySchema = z.object({ body: ticketBodySchema });

const newTicketSchema = z.object({
	body: ticketBodySchema,
	subject: z
		.string()
		.trim()
		.min(1, "Subject cannot be empty.")
		.max(ticketSubjectMaxLength, "Subject is too long."),
});

const openTicketLimitError = new TicketInputError({
	reason: `You can have at most ${maxOpenTicketsPerCustomer} open tickets. Please reply on an existing ticket or close one first.`,
});

const ticketNotFound = () => data({ error: "Ticket not found." }, { status: 404 });

export const recoverTicketInput = <A, E, R>(effect: Effect.Effect<A, E | TicketInputError, R>) =>
	effect.pipe(
		Effect.catchIf(
			(error): error is TicketInputError => error instanceof TicketInputError,
			(error) => Effect.succeed(data({ error: error.reason }, { status: 400 })),
		),
	);

const parseTicketForm = Effect.fn(function* <S extends z.ZodType>(request: Request, schema: S) {
	const form = yield* fromPromise(() => request.formData());
	const result = schema.safeParse(Object.fromEntries(form.entries()));
	if (!result.success) {
		return yield* new TicketInputError({
			reason: result.error.issues[0]?.message ?? "Invalid input.",
		});
	}
	return result.data;
});

const parseTicketNumber = (value: string) => {
	const ticketNumber = Number(value);
	return Number.isSafeInteger(ticketNumber) && ticketNumber > 0
		? Effect.succeed(ticketNumber)
		: Effect.fail(ticketNotFound());
};

const ticketColumns = {
	id: ticket.id,
	status: ticket.status,
	subject: ticket.subject,
	createdOn: ticket.createdOn,
	updatedOn: ticket.updatedOn,
	customerId: ticket.customerId,
	customerEmail: customer.email,
	ticketNumber: ticket.ticketNumber,
};

export type TicketListFilter = "all" | "open" | "closed";

export const listTickets = (input: { customerId?: string; filter?: TicketListFilter }) => {
	const priorityStatus: TTicketStatuses = input.customerId
		? "awaiting_customer"
		: "awaiting_support";
	const statusCondition = match(input.filter ?? "all")
		.with("all", () => undefined)
		.with("closed", () => eq(ticket.status, "closed"))
		.with("open", () => ne(ticket.status, "closed"))
		.exhaustive();
	return fromPromise(() =>
		getDb()
			.select(ticketColumns)
			.from(ticket)
			.innerJoin(customer, eq(customer.id, ticket.customerId))
			.where(
				and(
					statusCondition,
					input.customerId ? eq(ticket.customerId, input.customerId) : undefined,
				),
			)
			.orderBy(
				sql`case when ${ticket.status} = ${priorityStatus} then 0 else 1 end`,
				desc(ticket.updatedOn),
			),
	);
};

export type TicketSummary = Effect.Success<ReturnType<typeof listTickets>>[number];

const getTicketThread = Effect.fn(function* (input: { customerId?: string; ticketNumber: string }) {
	const ticketNumber = yield* parseTicketNumber(input.ticketNumber);
	const found = (yield* fromPromise(() =>
		getDb()
			.select(ticketColumns)
			.from(ticket)
			.innerJoin(customer, eq(customer.id, ticket.customerId))
			.where(
				and(
					eq(ticket.ticketNumber, ticketNumber),
					input.customerId ? eq(ticket.customerId, input.customerId) : undefined,
				),
			),
	)).at(0);
	if (!found) {
		return yield* Effect.fail(ticketNotFound());
	}
	const messages = yield* fromPromise(() =>
		getDb()
			.select({
				id: ticketMessage.id,
				body: ticketMessage.body,
				author: ticketMessage.author,
				createdOn: ticketMessage.createdOn,
			})
			.from(ticketMessage)
			.where(eq(ticketMessage.ticketId, found.id))
			.orderBy(asc(ticketMessage.createdOn)),
	);
	return { messages, ticket: found };
});

export type TicketThread = Effect.Success<ReturnType<typeof getTicketThread>>;

type TicketForNotification = Pick<TicketSummary, "subject" | "ticketNumber" | "customerEmail">;

const notifyRecipient = (input: {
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
			ticketUrl: new URL($path("/admin/tickets/:ticketNumber", { ticketNumber }), frontendUrl).href,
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
			ticketUrl: new URL($path("/support/:ticketNumber", { ticketNumber }), frontendUrl).href,
		}))
		.exhaustive();
	return sendEmail({
		recipient: email.recipient,
		subject: `[Ryot #${ticketNumber}] ${input.ticket.subject}`,
		element: TicketNotificationEmail({ ...email, message: input.body }),
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.logError("Failed to send ticket notification", { cause, ticketNumber }),
		),
	);
};

type Transaction = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];

const transact = <A>(run: (tx: Transaction) => Effect.Effect<A, WebsiteFailure>) =>
	fromPromise(() => getDb().transaction((tx) => Effect.runPromise(run(tx))));

const hasOpenTicketCapacity = Effect.fn(function* (tx: Transaction, customerId: string) {
	yield* fromPromise(() =>
		tx.select({ id: customer.id }).from(customer).where(eq(customer.id, customerId)).for("update"),
	);
	const openTickets = yield* fromPromise(() =>
		tx
			.select({ count: sql<number>`count(*)::int` })
			.from(ticket)
			.where(and(ne(ticket.status, "closed"), eq(ticket.customerId, customerId))),
	);
	return (openTickets.at(0)?.count ?? 0) < maxOpenTicketsPerCustomer;
});

const canWriteTicket = Effect.fn(function* (input: {
	tx: Transaction;
	ticket: TicketSummary;
	author: TTicketMessageAuthors;
}) {
	const current = yield* fromPromise(() =>
		input.tx
			.select({ status: ticket.status })
			.from(ticket)
			.where(eq(ticket.id, input.ticket.id))
			.for("update"),
	);
	if (input.author === "customer" && current.at(0)?.status === "closed") {
		return yield* hasOpenTicketCapacity(input.tx, input.ticket.customerId);
	}
	return true;
});

const createTicket = Effect.fn(function* (input: {
	body: string;
	subject: string;
	customer: { id: string; email: string };
}) {
	const created = yield* transact((tx) =>
		Effect.gen(function* () {
			if (!(yield* hasOpenTicketCapacity(tx, input.customer.id))) {
				return undefined;
			}
			const row = (yield* fromPromise(() =>
				tx
					.insert(ticket)
					.values({ subject: input.subject, customerId: input.customer.id })
					.returning({ id: ticket.id, ticketNumber: ticket.ticketNumber }),
			)).at(0);
			if (!row) {
				return yield* new WebsiteFailure({ cause: "Ticket insert returned no row" });
			}
			yield* fromPromise(() =>
				tx.insert(ticketMessage).values({ ticketId: row.id, body: input.body, author: "customer" }),
			);
			return row;
		}),
	);
	if (!created) {
		return yield* openTicketLimitError;
	}
	yield* notifyRecipient({
		body: input.body,
		isNewTicket: true,
		author: "customer",
		ticket: {
			subject: input.subject,
			ticketNumber: created.ticketNumber,
			customerEmail: input.customer.email,
		},
	});
	return created;
});

const addTicketMessage = Effect.fn(function* (input: {
	body: string;
	ticket: TicketSummary;
	author: TTicketMessageAuthors;
}) {
	const status = match(input.author)
		.returnType<TTicketStatuses>()
		.with("customer", () => "awaiting_support")
		.with("support", () => "awaiting_customer")
		.exhaustive();
	const written = yield* transact((tx) =>
		Effect.gen(function* () {
			if (!(yield* canWriteTicket({ ...input, tx }))) {
				return false;
			}
			yield* fromPromise(() =>
				tx
					.insert(ticketMessage)
					.values({ body: input.body, author: input.author, ticketId: input.ticket.id }),
			);
			yield* fromPromise(() =>
				tx
					.update(ticket)
					.set({ status, updatedOn: new Date() })
					.where(eq(ticket.id, input.ticket.id)),
			);
			return true;
		}),
	);
	if (!written) {
		return yield* openTicketLimitError;
	}
	yield* notifyRecipient(input);
	return undefined;
});

const setTicketClosed = Effect.fn(function* (input: {
	closed: boolean;
	ticket: TicketSummary;
	author: TTicketMessageAuthors;
}) {
	const written = yield* transact((tx) =>
		Effect.gen(function* () {
			if (!input.closed && !(yield* canWriteTicket({ ...input, tx }))) {
				return false;
			}
			yield* fromPromise(() =>
				tx
					.update(ticket)
					.set({ updatedOn: new Date(), status: input.closed ? "closed" : "awaiting_support" })
					.where(eq(ticket.id, input.ticket.id)),
			);
			return true;
		}),
	);
	if (!written) {
		return yield* openTicketLimitError;
	}
	return undefined;
});

export const requireCustomer = Effect.fn(function* (request: Request, returnTo: string) {
	const account = yield* getCustomerFromCookie(request);
	if (account) {
		return account;
	}
	return yield* Effect.fail(redirect(getLoginUrl(returnTo)));
});

const getTicketPath = (ticketNumber: string, author: TTicketMessageAuthors) =>
	author === "customer"
		? $path("/support/:ticketNumber", { ticketNumber })
		: $path("/admin/tickets/:ticketNumber", { ticketNumber });

export const openTicket = Effect.fn(function* (request: Request) {
	const account = yield* requireCustomer(request, $path("/support"));
	const input = yield* parseTicketForm(request, newTicketSchema);
	const created = yield* createTicket({ ...input, customer: account });
	return redirect($path("/support/:ticketNumber", { ticketNumber: String(created.ticketNumber) }));
});

export const loadTicketThread = Effect.fn(function* (
	request: Request,
	ticketNumber: string,
	author: TTicketMessageAuthors,
) {
	const ticketPath = getTicketPath(ticketNumber, author);
	if (author === "customer") {
		const account = yield* requireCustomer(request, ticketPath);
		return yield* getTicketThread({ ticketNumber, customerId: account.id });
	}
	yield* requireAdmin(request, ticketPath);
	return yield* getTicketThread({ ticketNumber });
});

export const updateTicketThread = Effect.fn(function* (
	request: Request,
	ticketNumber: string,
	author: TTicketMessageAuthors,
) {
	const thread = yield* loadTicketThread(request, ticketNumber, author);
	const input = { author, ticket: thread.ticket };
	const intent = getActionIntent(request);
	yield* match(intent)
		.with("reply", () =>
			parseTicketForm(request, ticketReplySchema).pipe(
				Effect.flatMap(({ body }) => addTicketMessage({ ...input, body })),
			),
		)
		.with("close", "reopen", (value) => setTicketClosed({ ...input, closed: value === "close" }))
		.otherwise(() => Effect.fail(new TicketInputError({ reason: "Unknown action." })));
	return redirect(getTicketPath(ticketNumber, author));
});
