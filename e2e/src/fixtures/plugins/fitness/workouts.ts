import { randomUuid } from "@ryot-app/testing/random";
import { Effect } from "effect";

import type { Client } from "~/fixtures/kernel/auth";
import { createEntity } from "~/fixtures/kernel/entities";
import { listEventSchemas, requireEventSchemaBySlug } from "~/fixtures/kernel/event-schemas";

import { findFitnessEntitySchema } from "./exercises";

export const LARGE_WORKOUT_BUDGET = { testMs: 930_000, eventsMs: 600_000 };

export const createWorkoutEntityFixture = (
	client: Client,
	options: { name?: string; endedAt?: string; startedAt?: string } = {},
) =>
	Effect.gen(function* () {
		const { schema: workoutSchema } = yield* findFitnessEntitySchema(client, "workout");

		const workout = yield* createEntity(client, {
			entitySchema: workoutSchema.reference,
			name: options.name ?? `Workout ${yield* randomUuid}`,
			properties: {
				endedAt: options.endedAt ?? "2026-04-27T11:00:00Z",
				startedAt: options.startedAt ?? "2026-04-27T10:00:00Z",
			},
		});

		return { workoutId: workout.id };
	});

export const findWorkoutSetEventSchema = (client: Client) =>
	Effect.gen(function* () {
		const { schema: exerciseSchema } = yield* findFitnessEntitySchema(client, "exercise");
		const eventSchemas = yield* listEventSchemas(client, exerciseSchema.reference);
		const workoutSetEventSchema = requireEventSchemaBySlug(eventSchemas, "workout-set");

		return { workoutSetEventSchema };
	});
