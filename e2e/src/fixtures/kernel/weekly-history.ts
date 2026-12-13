import { Effect } from "effect";

import { listEventSchemas, requireEventSchemaBySlug } from "~/fixtures/kernel/event-schemas";
import { findFitnessEntitySchema } from "~/fixtures/plugins/fitness/exercises";
import { createWorkoutEntityFixture } from "~/fixtures/plugins/fitness/workouts";
import { createBuiltinMediaLifecycleFixture } from "~/fixtures/plugins/media";

import type { Client } from "./auth";

export const weeksCode =
	'return await ryot.call("kernel:application.history.weeks",{completion:"ryot/media:book",session:"ryot/fitness:workout",count:3});';
export const seedWeeks = (client: Client) =>
	Effect.gen(function* () {
		const { schema } = yield* findFitnessEntitySchema(client, "workout");
		const eventSchemaSlug = requireEventSchemaBySlug(
			yield* listEventSchemas(client, schema.reference),
			"workout-completed",
		).id;
		for (const day of ["03", "04", "05", "10", "11"]) {
			const startedAt = "2026-11-" + day + "T10:00:00.000Z";
			const endedAt = "2026-11-" + day + "T11:00:00.000Z";
			const { workoutId } = yield* createWorkoutEntityFixture(client, {
				endedAt,
				startedAt,
				name: "Session " + day,
			});
			yield* client.call((c) =>
				c.events.create({
					payload: [
						{
							eventSchemaSlug,
							entityId: workoutId,
							occurredAt: endedAt,
							properties: { workoutName: "Session " + day },
						},
					],
				}),
			);
		}
		for (const [day, name] of [
			["04", "The Left Hand of Darkness"],
			["11", "The Dispossessed"],
		] as const) {
			const book = yield* createBuiltinMediaLifecycleFixture(client, { name });
			yield* client.call((c) =>
				c.events.create({
					payload: [
						{
							properties: {},
							entityId: book.entityId,
							eventSchemaSlug: book.completeEventSchemaSlug,
							occurredAt: "2026-11-" + day + "T15:00:00.000Z",
						},
					],
				}),
			);
		}
	});
