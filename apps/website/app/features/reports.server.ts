import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { Effect, Schedule } from "effect";
import { z } from "zod";

import { responseReport } from "~/drizzle/schema.server";
import { getDb } from "~/server/config.server";
import { fromPromise } from "~/server/effect.server";

const report = z.strictObject({
	reason: z.enum(["danger", "abuse", "sexual", "other"]),
	excerpt: z.string().trim().min(1).max(2000).optional(),
	explanation: z.string().trim().min(1).max(1000).optional(),
});
export const receiveReport = Effect.fn(function* (input: unknown) {
	const parsed = report.safeParse(input);
	if (!parsed.success) {
		return 400;
	}
	return yield* fromPromise(() => getDb().insert(responseReport).values(parsed.data)).pipe(
		Effect.as(204),
		Effect.orElseSucceed(() => 503),
	);
});
export const pendingReports = Effect.fn(function* () {
	return yield* fromPromise(() =>
		getDb()
			.select()
			.from(responseReport)
			.where(
				and(
					isNull(responseReport.outcome),
					sql`${responseReport.created} > now() - interval '90 days'`,
				),
			)
			.orderBy(asc(responseReport.created))
			.limit(50),
	);
});
export const reviewReport = Effect.fn(function* (form: FormData) {
	const parsed = z
		.object({ id: z.uuid(), outcome: z.enum(["safeguard", "dismissed"]) })
		.safeParse(Object.fromEntries(form));
	if (!parsed.success) {
		return yield* Effect.fail(new Response(null, { status: 400 }));
	}
	yield* fromPromise(() =>
		getDb()
			.update(responseReport)
			.set({ outcome: parsed.data.outcome })
			.where(and(eq(responseReport.id, parsed.data.id), isNull(responseReport.outcome))),
	);
	return undefined;
});
export const startReportCleanup = fromPromise(() =>
	getDb().execute(sql`
 WITH expired AS (
 DELETE FROM response_report WHERE created <= now() - interval '90 days' RETURNING reason, coalesce(outcome,'unreviewed') AS outcome
 )
 INSERT INTO response_report_total (reason,outcome,total)
 SELECT reason,outcome,count(*) FROM expired GROUP BY reason,outcome
 ON CONFLICT (reason,outcome) DO UPDATE SET total=response_report_total.total+excluded.total
`),
).pipe(
	Effect.catch(() => Effect.logError("Report expiration failed")),
	Effect.repeat(Schedule.spaced("1 hour")),
	Effect.forkDetach,
);
