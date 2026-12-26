import { rowsResult } from "../query-result-fixture";

export const WATCH_RECORDS = "watchRecordEvent";

export const watchRecordRow = (overrides: Record<string, unknown>) => ({
	id: "watch-1",
	properties: {},
	day: "2026-10-19",
	entityId: "episode-1",
	sessionEntityId: null,
	eventSchemaSlug: "complete",
	occurredAt: "2026-10-19T18:00:00.000Z",
	...overrides,
});

export const watchRecordsData = (rows: readonly Record<string, unknown>[]) => ({
	data: { records: rowsResult(rows, { limit: 100, hasMore: false, nextCursor: null }) },
});
