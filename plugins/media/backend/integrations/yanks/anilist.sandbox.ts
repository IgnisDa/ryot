import {
	executeRyotqlRecipe,
	type ExecutionMetadata,
	executionStartedAt,
	httpFailureResponse,
	type ScriptHost,
} from "@ryot-io/plugin-backend-sdk/core";
import {
	GraphqlError,
	type GraphqlQuery,
	GraphqlResponseError,
} from "@ryot-io/plugin-backend-sdk/graphql";
import { readImportCapture } from "@ryot-io/plugin-backend-sdk/imports";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { stringValue } from "@ryot-io/plugin-backend-sdk/wire";
import { DateTime, Effect, Option, Schema } from "@ryot-io/plugin-kit/effect";
import { JsonValue } from "@ryot-io/plugin-kit/schema";

import { type ListStateProperties, ListStatePropertiesSchema } from "../../../shared/list-state";
import { listStateSnapshotsRecipe } from "../../../shared/list-state-recipes";
import { catalogMessage } from "../../../shared/messages.generated";
import type { MediaIntegrationAdapterResult } from "../../imports/schemas";
import { MediaSandboxError } from "../../lib/failures";
import { accountServiceFailure, signedOutFailure } from "../../lib/service-failure";
import {
	type AnilistListEntry,
	type AnilistMediaType,
	anilistQueries,
	anilistRequest,
} from "../../lib/vendors/anilist";
import { captureIntegrationWindow } from "../artifacts";
import { integrationRecordId } from "../identity";
import { IntegrationWindowOutput, YankInput } from "../schemas";
import { sourceEventOperationId } from "../source-state";
import { AniListCarry, parseAniListEntry, sameAniListState } from "./anilist";

const definitionSlug = "integration.anilist";

const ANILIST_PAGE_SIZE = 100;
const AniListSettings = Schema.Struct({
	account: Schema.NonEmptyString,
	syncAnime: Schema.optional(Schema.Boolean),
	syncManga: Schema.optional(Schema.Boolean),
});

type AniListHost = Pick<
	ScriptHost,
	| "httpCall"
	| "executeRyotql"
	| "getOAuthAccessToken"
	| "getCurrentIntegration"
	| "invalidateOAuthAccessToken"
>;

const requestFailure = (status?: number) => accountServiceFailure("AniList", status);

const readAccessToken = (host: AniListHost) =>
	host
		.getOAuthAccessToken({ field: "account" })
		.pipe(Effect.mapError(() => signedOutFailure("AniList")));

const decodeErrorStatus = Schema.decodeUnknownOption(Schema.Struct({ status: Schema.Finite }));

const errorStatus = (error: unknown) => {
	if (error instanceof GraphqlResponseError) {
		return undefined;
	}
	if (!(error instanceof GraphqlError)) {
		return httpFailureResponse(error)?.status;
	}
	if (error.status < 200 || error.status >= 300) {
		return error.status;
	}
	const statuses = error.errors.flatMap((entry) =>
		Option.toArray(decodeErrorStatus(entry)).map(({ status }) => status),
	);
	return statuses.includes(401) ? 401 : statuses[0];
};

const requestAniList = <Data, Variables>(
	host: AniListHost,
	accessToken: string,
	query: GraphqlQuery<Data, Variables>,
	variables: Variables,
) =>
	anilistRequest(host, query, variables, accessToken).pipe(
		Effect.catch((error) =>
			Effect.gen(function* () {
				const status = errorStatus(error);
				if (status === 401) {
					yield* host.invalidateOAuthAccessToken({ accessToken, field: "account" });
				}
				return yield* requestFailure(status);
			}),
		),
	);

const readLatestSnapshots = Effect.fn("AniList.readLatestSnapshots")(function* (
	host: AniListHost,
	sourceAccountId: string,
	sourceEntryIds: readonly string[],
) {
	const latest = new Map<string, ListStateProperties>();
	const cursors = new Set<string>();
	const requested = new Set(sourceEntryIds);
	let after: string | undefined;
	for (;;) {
		const page = yield* executeRyotqlRecipe(
			host.executeRyotql,
			listStateSnapshotsRecipe({ reference: { kind: "self" } }),
			{ sourceEntryIds, sourceAccountId },
			{ pages: { snapshots: { after, limit: ANILIST_PAGE_SIZE } } },
		);
		for (const snapshot of page.items) {
			if (
				requested.has(snapshot.properties.sourceEntryId) &&
				!latest.has(snapshot.properties.sourceEntryId)
			) {
				latest.set(snapshot.properties.sourceEntryId, snapshot.properties);
			}
		}
		const nextCursor = page.pageInfo.nextCursor;
		if (latest.size === sourceEntryIds.length || !page.pageInfo.hasMore || nextCursor === null) {
			break;
		}
		if (cursors.has(nextCursor)) {
			return yield* new MediaSandboxError({
				message: "AniList snapshot lookup returned an invalid cursor",
			});
		}
		cursors.add(nextCursor);
		after = nextCursor;
	}
	return latest;
});

const stateVersion = Schema.encodeEffect(Schema.fromJsonString(ListStatePropertiesSchema));

const runAniListYank = Effect.fn("AniList.collect")(function* (
	input: typeof YankInput.Type,
	host: AniListHost,
	execution: ExecutionMetadata,
) {
	if (input.ingestionConfirmation) {
		return { chunkFiles: [], carryFile: null };
	}
	const integration = yield* host.getCurrentIntegration();
	const settings = yield* Schema.decodeUnknownEffect(AniListSettings)(
		integration.providerSpecifics,
	).pipe(
		Effect.mapError(
			() => new MediaSandboxError({ message: "AniList integration settings are invalid" }),
		),
	);
	let cursor: typeof AniListCarry.Type;
	let accessToken: string;
	if (input.ingestionArtifacts) {
		const carry = yield* readImportCapture("carry");
		cursor = yield* Schema.decodeEffect(Schema.fromJsonString(AniListCarry))(
			new TextDecoder().decode(carry),
		).pipe(
			Effect.mapError(
				() => new MediaSandboxError({ message: "AniList continuation state is invalid" }),
			),
		);
		if (cursor.accountConnectionId !== settings.account) {
			return yield* new MediaSandboxError({
				message: "AniList account connection changed during collection",
			});
		}
		({ accessToken } = yield* readAccessToken(host));
	} else {
		const mediaTypes: AnilistMediaType[] = [];
		if (settings.syncAnime !== false) {
			mediaTypes.push("ANIME");
		}
		if (settings.syncManga !== false) {
			mediaTypes.push("MANGA");
		}
		const mediaType = mediaTypes[0];
		if (!mediaType) {
			return yield* captureIntegrationWindow(
				definitionSlug,
				{ failures: [], entityGroups: [] },
				null,
			);
		}
		const startedAt = yield* executionStartedAt(execution);
		const observation = DateTime.make(startedAt);
		if (Option.isNone(observation)) {
			return yield* new MediaSandboxError({ message: "AniList execution start time is invalid" });
		}
		({ accessToken } = yield* readAccessToken(host));
		const { Viewer: viewer } = yield* requestAniList(host, accessToken, anilistQueries.viewer, {});
		if (!viewer || viewer.id <= 0) {
			return yield* requestFailure();
		}
		cursor = {
			chunk: 1,
			mediaType,
			sourceIndex: 0,
			sourceAccountId: String(viewer.id),
			nextMediaType: mediaTypes[1] ?? null,
			accountConnectionId: settings.account,
			observationAt: DateTime.formatIso(observation.value),
		};
	}
	const userId = Number(cursor.sourceAccountId);
	if (!Number.isSafeInteger(userId) || userId <= 0) {
		return yield* requestFailure();
	}
	const { MediaListCollection: collection } = yield* requestAniList(
		host,
		accessToken,
		anilistQueries.mediaListCollection,
		{ userId, chunk: cursor.chunk, type: cursor.mediaType, perChunk: ANILIST_PAGE_SIZE },
	);
	const lists = collection?.lists;
	if (!collection || collection.hasNextChunk === null || !lists) {
		return yield* requestFailure();
	}
	const identityById = new Map<
		number,
		{ readonly mediaId: number; readonly value: AnilistListEntry }
	>();
	for (const list of lists) {
		if (!list?.entries) {
			return yield* requestFailure();
		}
		for (const value of list.entries) {
			if (!value || value.id <= 0) {
				return yield* new MediaSandboxError({
					message: "AniList list collection contains an entry without a valid id",
				});
			}
			if (!identityById.has(value.id)) {
				identityById.set(value.id, {
					value,
					mediaId: value.mediaId > 0 ? value.mediaId : value.id,
				});
			}
		}
	}
	const entries = [...identityById.entries()].sort(
		([leftId, left], [rightId, right]) => left.mediaId - right.mediaId || leftId - rightId,
	);
	const failures: Array<MediaIntegrationAdapterResult["failures"][number]> = [];
	const pending: Array<{
		readonly mediaId: number;
		readonly itemIndex: number;
		readonly sourceLabel: string;
		readonly sourceEntryId: string;
		readonly properties: ListStateProperties;
	}> = [];
	let sourceIndex = cursor.sourceIndex;
	for (const [entryId, { value }] of entries) {
		const itemIndex = sourceIndex++;
		const sourceIdentifier = String(entryId);
		const sourceLabel = stringValue(value.media?.title?.userPreferred) ?? sourceIdentifier;
		const parsed = parseAniListEntry(value, {
			mediaType: cursor.mediaType,
			sourceAccountId: cursor.sourceAccountId,
		});
		if (Option.isNone(parsed)) {
			failures.push({
				itemIndex,
				sourceLabel,
				sourceIdentifier,
				stage: "input_transformation",
				detail: catalogMessage("import-failure.malformed-item"),
				entitySchemaSlug: cursor.mediaType === "ANIME" ? "anime" : "manga",
			});
			continue;
		}
		pending.push({
			itemIndex,
			sourceLabel,
			sourceEntryId: sourceIdentifier,
			mediaId: parsed.value.entry.mediaId,
			properties: parsed.value.properties,
		});
	}
	const previousStates = pending.length
		? yield* readLatestSnapshots(
				host,
				cursor.sourceAccountId,
				pending.map(({ sourceEntryId }) => sourceEntryId),
			)
		: new Map<string, ListStateProperties>();
	const entitySchemaSlug = cursor.mediaType === "ANIME" ? "anime" : "manga";
	const providerSlug = `${entitySchemaSlug}.anilist`;
	const entityGroups: Array<MediaIntegrationAdapterResult["entityGroups"][number]> = [];
	for (const entry of pending) {
		const previous = previousStates.get(entry.sourceEntryId);
		if (previous && sameAniListState(previous, entry.properties)) {
			continue;
		}
		const stateIdentity = yield* stateVersion(entry.properties).pipe(Effect.orDie);
		entityGroups.push({
			collectionMemberships: [],
			itemIndex: entry.itemIndex,
			entityRef: {
				providerSlug,
				entitySchemaSlug,
				kind: "resolved",
				sourceLabel: entry.sourceLabel,
				externalId: String(entry.mediaId),
			},
			events: [
				{
					eventSchemaSlug: "list-state",
					occurredAt: cursor.observationAt,
					operationId: yield* sourceEventOperationId([
						"anilist",
						cursor.sourceAccountId,
						entry.sourceEntryId,
						entry.properties.sourceUpdatedAt,
						stateIdentity,
					]),
					properties: yield* Schema.decodeUnknownEffect(Schema.Record(Schema.String, JsonValue))(
						yield* Schema.encodeEffect(Schema.toCodecJson(ListStatePropertiesSchema))(
							entry.properties,
						),
					),
					attribution: {
						sourceLabel: entry.sourceLabel,
						sourceIdentifier: entry.sourceEntryId,
						recordId: yield* integrationRecordId([
							"anilist-list-state",
							cursor.sourceAccountId,
							entry.sourceEntryId,
						]),
					},
				},
			],
		});
	}
	let next: null | typeof AniListCarry.Type = null;
	if (collection.hasNextChunk) {
		next = { ...cursor, sourceIndex, chunk: cursor.chunk + 1 };
	} else if (cursor.nextMediaType) {
		next = {
			...cursor,
			chunk: 1,
			sourceIndex,
			nextMediaType: null,
			mediaType: cursor.nextMediaType,
		};
	}
	return yield* captureIntegrationWindow(
		definitionSlug,
		{ failures, entityGroups },
		next ? yield* Schema.encodeEffect(Schema.fromJsonString(AniListCarry))(next) : null,
		cursor.sourceIndex,
	);
});

export default defineOperation({
	input: YankInput,
	name: "AniList yank",
	slug: definitionSlug,
	output: IntegrationWindowOutput,
	run: (input, host, execution) =>
		runAniListYank(input, host, execution).pipe(Effect.map((output) => ({ output }))),
});
