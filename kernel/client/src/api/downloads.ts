import { type BackupRunId, ImportRunId } from "@ryot-io/contract/schema/brands";
import { Effect } from "effect";

import {
	AuthenticatedApi,
	AuthenticatedApiError,
	bindAuthenticatedGroup,
} from "#/api/authenticated";
import { resolveApiUrl } from "#/api/origin";
import type { ApiScope } from "#/api/scope";
import { FileDownloads } from "#/modules/downloads/file";

const downloadTicket = Effect.fnUntraced(function* (
	scope: ApiScope,
	fileName: string,
	ticket: { readonly url: string },
) {
	const downloads = yield* FileDownloads;
	yield* downloads
		.download({ fileName, url: resolveApiUrl(scope.serverUrl, ticket.url) })
		.pipe(Effect.mapError((error) => new AuthenticatedApiError({ cause: error.cause })));
});

export const downloadArchive = Effect.fnUntraced(function* (scope: ApiScope, runId: BackupRunId) {
	const ticket = yield* bindAuthenticatedGroup(yield* AuthenticatedApi, "backups")(scope, (group) =>
		group.createDownloadTicket({ params: { id: runId } }),
	);
	yield* downloadTicket(scope, `ryot-backup-${runId}.zip`, ticket);
});

export const downloadIssues = Effect.fnUntraced(function* (scope: ApiScope, runId: string) {
	const ticket = yield* bindAuthenticatedGroup(yield* AuthenticatedApi, "imports")(scope, (group) =>
		group.createFailuresDownloadTicket({ params: { runId: ImportRunId.make(runId) } }),
	);
	yield* downloadTicket(scope, `ryot-import-issues-${runId}.json`, ticket);
});
