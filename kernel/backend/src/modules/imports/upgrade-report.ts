import { CurrentUser } from "@ryot-io/contract/auth-middleware";
import { RyotHttpApi } from "@ryot-io/contract/contract";
import { dieOnDbError } from "@ryot-io/contract/errors";
import type {
	UpgradeQuery,
	UpgradeReport,
	UpgradeRow,
} from "@ryot-io/contract/modules/upgrade-report/contract";
import { EntityId, type UserId } from "@ryot-io/contract/schema/brands";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { and, asc, count, eq, isNull, or } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { DatabaseSession } from "#platform/db/session";
import { entity } from "#schema/tables/entities";
import { upgradeOutcome as outcome } from "#schema/tables/upgrade-outcomes";

const pageSize = 50;
const reasons = {
	setup: kernelMessage("upgrade.reason.setup"),
	waiting: kernelMessage("upgrade.reason.waiting"),
	missing: kernelMessage("upgrade.reason.missing"),
	partial: kernelMessage("upgrade.reason.partial"),
	stopped: kernelMessage("upgrade.reason.stopped"),
	unlinked: kernelMessage("upgrade.reason.unlinked"),
	unsupported: kernelMessage("upgrade.reason.unsupported"),
	unavailable: kernelMessage("upgrade.reason.unavailable"),
	"invalid-url": kernelMessage("upgrade.reason.invalid-url"),
};
const labels = {
	preferences: () => kernelMessage("upgrade.label.preferences"),
	item: (name: string) => kernelMessage("upgrade.label.item", { name }),
	link: (name: string) => kernelMessage("upgrade.label.link", { name }),
	list: (name: string) => kernelMessage("upgrade.label.list", { name }),
	review: (name: string) => kernelMessage("upgrade.label.review", { name }),
	session: (name: string) => kernelMessage("upgrade.label.session", { name }),
	activity: (name: string) => kernelMessage("upgrade.label.activity", { name }),
	template: (name: string) => kernelMessage("upgrade.label.template", { name }),
	measurement: (name: string) => kernelMessage("upgrade.label.measurement", { name }),
	integration: (name: string) => kernelMessage("upgrade.label.integration", { name }),
};
const remedyFor = (
	row: Pick<typeof outcome.$inferSelect, "reason" | "category" | "entityId">,
): UpgradeRow["remedy"] => {
	if (row.category === "preferences") {
		return "preferences";
	}
	return row.reason && row.reason !== "unsupported" && row.reason !== "invalid-url" && !row.entityId
		? "imports"
		: null;
};
export class UpgradeReportService extends Context.Service<UpgradeReportService>()(
	"@ryot-io/kernel-backend/modules/imports/upgrade-report/UpgradeReportService",
	{
		make: Effect.gen(function* () {
			const session = yield* DatabaseSession;
			const list = Effect.fn("UpgradeReportService.list")(function* (
				userId: UserId,
				query: typeof UpgradeQuery.Type,
			) {
				const offset = query.offset ?? 0;
				const owned = eq(outcome.userId, userId);
				const counts = yield* session.run((db) =>
					db
						.select({ total: count(), status: outcome.status })
						.from(outcome)
						.where(owned)
						.groupBy(outcome.status),
				);
				const totals = { omitted: 0, pending: 0, attention: 0, transferred: 0 };
				for (const row of counts) {
					totals[row.status] = row.total;
				}
				const page = yield* session.run((db) =>
					db
						.select({
							seq: outcome.seq,
							name: outcome.name,
							entityId: entity.id,
							status: outcome.status,
							reason: outcome.reason,
							category: outcome.category,
						})
						.from(outcome)
						.leftJoin(
							entity,
							and(
								eq(entity.id, outcome.entityId),
								or(isNull(entity.userId), eq(entity.userId, userId)),
							),
						)
						.where(and(owned, query.status ? eq(outcome.status, query.status) : undefined))
						.orderBy(asc(outcome.seq))
						.offset(offset)
						.limit(pageSize + 1),
				);
				const rows = page
					.slice(0, pageSize)
					.map((row): UpgradeRow => ({
						status: row.status,
						key: String(row.seq),
						remedy: remedyFor(row),
						label: labels[row.category](row.name),
						reason: row.reason ? reasons[row.reason] : null,
						entityId: row.entityId ? EntityId.make(row.entityId) : null,
					}));
				return {
					rows,
					totals,
					nextOffset: page.length > pageSize ? offset + pageSize : null,
				} satisfies UpgradeReport;
			});
			return { list };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
export const UpgradeReportRoutesLive = HttpApiBuilder.group(
	RyotHttpApi,
	"upgradeReport",
	(handlers) =>
		handlers.handle("list", ({ query }) =>
			Effect.gen(function* () {
				const user = yield* CurrentUser;
				return yield* (yield* UpgradeReportService).list(user.id, query).pipe(dieOnDbError);
			}),
		),
);
