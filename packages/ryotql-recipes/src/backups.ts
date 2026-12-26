import {
	BackupRunArtifactProvider,
	BackupRunFailure,
	BackupRunKind,
	BackupRunStatus,
} from "@ryot-io/contract/modules/backups/schemas";
import { BackupRunId } from "@ryot-io/contract/schema/brands";
import {
	column,
	defineRecipe,
	descending,
	type Recipe,
	selectedField,
	selectedRows,
	table,
} from "@ryot-io/ryotql";
import { Result, Schema } from "effect";

import { IsoDateString } from "./codecs";

const run = table("backupRun", "run");
const selection = {
	id: selectedField(column(run, "id"), BackupRunId),
	kind: selectedField(column(run, "kind"), BackupRunKind),
	status: selectedField(column(run, "status"), BackupRunStatus),
	progress: selectedField(column(run, "progress"), Schema.Finite),
	createdAt: selectedField(column(run, "createdAt"), IsoDateString),
	failure: selectedField(column(run, "failure"), Schema.NullOr(BackupRunFailure)),
	startedAt: selectedField(column(run, "startedAt"), Schema.NullOr(IsoDateString)),
	expiresAt: selectedField(column(run, "expiresAt"), Schema.NullOr(IsoDateString)),
	finishedAt: selectedField(column(run, "finishedAt"), Schema.NullOr(IsoDateString)),
	artifactProvider: selectedField(
		column(run, "artifactProvider"),
		Schema.NullOr(BackupRunArtifactProvider),
	),
};

export const backupRunsRecipe = defineRecipe({
	map: ({ runs }) => Result.succeed(runs),
	queries: {
		runs: selectedRows(run, {
			selection,

			limit: 20,
			orderBy: [descending(column(run, "createdAt")), descending(column(run, "id"))],
		}),
	},
});

export type BackupRunItem = BackupRunsPage["items"][number];
export type BackupRunsPage = Recipe.Success<typeof backupRunsRecipe>;
