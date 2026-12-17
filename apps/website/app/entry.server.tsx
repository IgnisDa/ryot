import { Effect } from "effect";
import { isbot } from "isbot";
import { renderToReadableStream } from "react-dom/server";
import { type EntryContext, ServerRouter } from "react-router";

import { startDeletions } from "~/features/account/deletion.server";
import { startReconciliation } from "~/features/billing/reconcile.server";
import { receiveReport, startReportCleanup } from "~/features/reports.server";
import { startTicketCleanup } from "~/features/support/tickets.server";
import { WebsiteFailure } from "~/server/effect.server";
import { runMigrations } from "~/server/migrations.server";
import { runPromise } from "~/server/runtime.server";

export const submitReport = (body: unknown) => receiveReport(body);
export const startWebsite = () =>
	runPromise(
		runMigrations().pipe(
			Effect.andThen(startReconciliation),
			Effect.andThen(startDeletions),
			Effect.andThen(startReportCleanup),
			Effect.andThen(startTicketCleanup),
		),
	);

if (import.meta.env.DEV) {
	await runPromise(runMigrations());
}

const ABORT_DELAY = 5_000;

export default function handleRequest(
	request: Request,
	responseStatusCode: number,
	responseHeaders: Headers,
	reactRouterContext: EntryContext,
) {
	return runPromise(
		Effect.gen(function* () {
			if (request.method.toUpperCase() === "HEAD") {
				return new Response(null, { headers: responseHeaders, status: responseStatusCode });
			}

			const isBot = isbot(request.headers.get("user-agent") ?? "");

			const stream = yield* Effect.tryPromise({
				catch: (cause) => new WebsiteFailure({ cause }),
				try: (signal) =>
					renderToReadableStream(<ServerRouter url={request.url} context={reactRouterContext} />, {
						signal,
						onError(error: unknown) {
							// oxlint-disable-next-line no-param-reassign
							responseStatusCode = 500;
							console.error(error);
						},
					}),
			}).pipe(Effect.timeout(ABORT_DELAY));

			if (isBot) {
				yield* Effect.promise(() => stream.allReady);
			}

			responseHeaders.set("Content-Type", "text/html");

			return new Response(stream, { headers: responseHeaders, status: responseStatusCode });
		}),
	);
}
