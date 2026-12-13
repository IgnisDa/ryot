import type { UpgradeStatus } from "@ryot-io/contract/modules/upgrade-report/contract";
import { index, serial, snakeCase, text, unique } from "drizzle-orm/pg-core";

import { user } from "./auth";

export const upgradeOutcome = snakeCase.table(
	"upgrade_outcome",
	{
		seq: serial().primaryKey(),
		userId: text()
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		sourceKind: text().notNull(),
		sourceId: text().notNull(),
		name: text().notNull(),
		category: text()
			.notNull()
			.$type<
				| "activity"
				| "review"
				| "preferences"
				| "measurement"
				| "workout"
				| "item"
				| "link"
				| "list"
				| "integration"
				| "template"
			>(),
		status: text().notNull().$type<UpgradeStatus>(),
		reason: text().$type<
			| "partial"
			| "setup"
			| "missing"
			| "stopped"
			| "waiting"
			| "unsupported"
			| "unavailable"
			| "unlinked"
		>(),
		entityId: text(),
		eventId: text(),
		admissionKey: text(),
		runId: text(),
		operationId: text(),
	},
	(t) => [
		unique("upgrade_outcome_source").on(t.userId, t.sourceKind, t.sourceId),
		index("upgrade_outcome_page").on(t.userId, t.seq),
		index("upgrade_outcome_admission").on(t.userId, t.admissionKey),
		index("upgrade_outcome_operation").on(t.runId, t.operationId),
	],
);
