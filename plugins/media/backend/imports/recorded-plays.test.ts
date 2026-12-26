import { expect } from "bun:test";

import { Effect } from "@ryot-io/plugin-kit/effect";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import { ryotqlRows } from "../../tests/backend/automations/automation-test-utils";
import { onePlayPerSpan } from "./groups";
import { withoutRecordedPlays } from "./recorded-plays";
import type { MediaImportBatchEntityGroup } from "./schemas";

const span = (day: string) => ({
	startsAt: Date.parse(`${day}T00:00:00Z`),
	endsAt: Date.parse(`${day}T00:00:00Z`) + 24 * 60 * 60 * 1000,
});
const play = (day: string, time: string) => ({
	properties: {},
	unlessPlayedIn: span(day),
	eventSchemaSlug: "complete",
	operationId: `${day}T${time}`,
	occurredAt: `${day}T${time}:00.000Z`,
});
const group = (
	externalId: string,
	events: MediaImportBatchEntityGroup["events"],
	collections: readonly string[] = [],
): MediaImportBatchEntityGroup => ({
	events,
	itemIndex: 0,
	collectionMemberships: collections.map((collectionName) => ({ collectionName })),
	entityRef: {
		externalId,
		kind: "resolved",
		sourceLabel: "Title",
		entitySchemaSlug: "video",
		providerSlug: "video.youtube",
	},
});

const recorded = (externalId: string, occurredAt: string, providerSlug = "video.youtube") => ({
	externalId,
	occurredAt,
	providerSlug,
	entitySchemaSlug: "video",
});

it.live(
	"adds one play a day for a title and none for a day that already has one",
	() =>
		Effect.gen(function* () {
			const unrecorded = yield* withoutRecordedPlays(
				[
					group("a", [play("2026-01-01", "10:00"), play("2026-01-01", "12:00")]),
					group("a", [play("2026-01-01", "14:00"), play("2026-01-02", "09:00")]),
					group("b", [play("2026-01-01", "10:00")]),
					group("c", [play("2026-01-01", "10:00")], ["Saved"]),
					group("d", [play("2026-01-01", "10:00")]),
					group("followed", []),
				],
				{
					executeRyotql: () =>
						Effect.succeed(
							ryotqlRows("plays", [
								recorded("b", "2026-01-01T00:00:00.000Z"),
								recorded("c", "2026-01-01T23:59:59.000Z"),
								recorded("d", "2026-01-02T00:00:00.000Z"),
								recorded("d", "2026-01-01T10:00:00.000Z", "video.other"),
							]),
						),
				},
			);
			expect(
				onePlayPerSpan(unrecorded).map(({ events, entityRef, collectionMemberships }) => [
					entityRef.kind === "resolved" ? entityRef.externalId : null,
					events.map(({ operationId }) => operationId),
					collectionMemberships.length,
				]),
			).toEqual([
				["a", ["2026-01-01T10:00"], 0],
				["a", ["2026-01-02T09:00"], 0],
				["c", [], 1],
				["d", ["2026-01-01T10:00"], 0],
				["followed", [], 0],
			]);
		}),
	testTimeout,
);
