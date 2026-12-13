import type { UpgradeStatus } from "@ryot-io/contract/modules/upgrade-report/contract";
import { index, serial, snakeCase, text, unique } from "drizzle-orm/pg-core";

import { user } from "./auth";

export const upgradeOutcome = snakeCase.table(
	"upgrade_outcome",
	{
		runId: text(),
		eventId: text(),
		entityId: text(),
		operationId: text(),
		admissionKey: text(),
		name: text().notNull(),
		seq: serial().primaryKey(),
		sourceId: text().notNull(),
		sourceKind: text().notNull(),
		status: text().notNull().$type<UpgradeStatus>(),
		userId: text()
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		reason: text().$type<
			| "setup"
			| "partial"
			| "missing"
			| "stopped"
			| "waiting"
			| "unlinked"
			| "invalid-url"
			| "unsupported"
			| "unavailable"
		>(),
		category: text()
			.notNull()
			.$type<
				| "item"
				| "link"
				| "list"
				| "review"
				| "session"
				| "activity"
				| "template"
				| "preferences"
				| "measurement"
				| "integration"
			>(),
	},
	(t) => [
		unique("upgrade_outcome_source").on(t.userId, t.sourceKind, t.sourceId),
		index("upgrade_outcome_page").on(t.userId, t.seq),
		index("upgrade_outcome_admission").on(t.userId, t.admissionKey),
		index("upgrade_outcome_operation").on(t.runId, t.operationId),
	],
);
