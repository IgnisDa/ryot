import { expect } from "bun:test";

import { layer } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { insertUsers, legacyDatabaseLayer } from "./legacy-database.test-support";
import { withReservedConnection } from "./shared";
import { buildMeasurementMigrationSql } from "./user-measurement-mapping";
import {
	buildWorkoutCompletedEventMigrationSql,
	buildWorkoutMigrationSql,
	buildWorkoutSetEventMigrationSql,
	buildWorkoutTemplateMigrationSql,
	buildWorkoutToTemplateRelationshipMigrationSql,
} from "./workout-mapping";

const accountSql = `
	CREATE TABLE old_user (id text PRIMARY KEY, preferences jsonb NOT NULL);
	INSERT INTO plugin (id,status,package_id,activation_id) VALUES ('fitness','installed','ryot/fitness','fitness-activation');`;

const schema = (slug: string) => ({ slug, pluginId: "fitness" });
const migrate = buildMeasurementMigrationSql({
	entryEntitySchema: schema("measurement-entry"),
	libraryEntitySchema: schema("fitness-library"),
	metricEntitySchema: schema("measurement-metric"),
	readingEventSchema: schema("measurement-reading"),
	pinRelationshipSchema: schema("measurement-metric-pinned"),
});

layer(legacyDatabaseLayer("legacy_measurement"))((test) => {
	test.effect(
		"keeps zero, units and the original session when replaying a two-statistic measurement",
		() =>
			withReservedConnection((connection) =>
				Effect.gen(function* () {
					yield* insertUsers(connection, ["owner"]);
					yield* connection.executeRaw(
						`DO $$ BEGIN
						${accountSql}
						CREATE TABLE user_measurement (user_id text, timestamp timestamptz, information jsonb, comment text, PRIMARY KEY(user_id,timestamp));
						INSERT INTO entity (id,user_id,entity_schema_slug,entity_schema_plugin_id,name,properties)
						VALUES ('library','owner','fitness-library','fitness','Library','{}');
						INSERT INTO old_user VALUES ('owner','{"fitness":{"measurements":{"statistics":[{"name":"weight","unit":"kg"},{"name":"waist","unit":"cm"}]}}}');
						INSERT INTO user_measurement VALUES ('owner','2026-01-03T07:30:00Z',
						'{"statistics":[{"name":"weight","value":"72.4"},{"name":"waist","value":"0"}]}','Before breakfast');
						END $$`,
						[],
					);
					const readings = () =>
						connection.execute(
							`SELECT metric.name,metric.properties->>'unit' AS unit,reading.properties->>'value' AS value,
						entry.properties->>'comment' AS comment, reading.occurred_at = '2026-01-03T07:30:00Z'::timestamptz AS timely
						FROM event reading JOIN entity metric ON metric.id=reading.entity_id AND metric.user_id=reading.user_id
						JOIN entity entry ON entry.id=reading.session_entity_id AND entry.user_id=reading.user_id
						WHERE reading.user_id='owner' AND reading.event_schema_slug='measurement-reading'
						ORDER BY metric.name`,
							[],
							undefined,
						);
					const expected = [
						{ unit: "cm", value: "0", timely: true, name: "Waist", comment: "Before breakfast" },
						{
							unit: "kg",
							timely: true,
							value: "72.4",
							name: "Weight",
							comment: "Before breakfast",
						},
					];
					yield* connection.executeRaw(migrate, []);
					expect(yield* readings()).toEqual(expected);
					yield* connection.executeRaw(migrate, []);
					expect(yield* readings()).toEqual(expected);
					expect(
						yield* connection.execute(
							`SELECT count(*)::int AS sessions FROM entity WHERE entity_schema_slug='measurement-entry'`,
							[],
							undefined,
						),
					).toEqual([{ sessions: 1 }]);
					expect(
						yield* connection.execute(
							`SELECT count(*)::int AS total FROM upgrade_outcome o JOIN entity e ON e.id=o.entity_id AND e.user_id=o.user_id WHERE o.status='transferred' AND e.entity_schema_slug='measurement-entry'`,
							[],
							undefined,
						),
					).toEqual([{ total: 1 }]);
				}),
			),
	);
});

layer(legacyDatabaseLayer("legacy_workout"))((test) => {
	test.effect(
		"retains both identical sets and the template link without counting the template as training",
		() =>
			withReservedConnection((connection) =>
				Effect.gen(function* () {
					yield* insertUsers(connection, ["owner"]);
					yield* connection.executeRaw(
						`DO $$ BEGIN
						${accountSql}
						INSERT INTO old_user VALUES ('owner','{}');
						CREATE TABLE workout_template (id text PRIMARY KEY,user_id text,name text,created_on timestamptz,information jsonb);
						CREATE TABLE workout (id text PRIMARY KEY,user_id text,name text,start_time timestamptz,end_time timestamptz,
						duration int,calories_burnt numeric,template_id text,information jsonb);
						INSERT INTO entity (id,user_id,entity_schema_slug,entity_schema_plugin_id,name,properties)
						VALUES ('press','owner','exercise','fitness','Press','{}');
						INSERT INTO workout_template VALUES ('routine','owner','Routine','2026-01-02T07:30Z',
						'{"exercises":[{"id":"press","lot":"reps_and_weight","unit_system":"metric","sets":[{"statistic":{"weight":"40","reps":"5"}}]}]}');
						INSERT INTO workout VALUES ('session','owner','Training','2026-01-03T07:30Z','2026-01-03T08:00Z',1800,100,'routine',
						'{"exercises":[{"id":"press","lot":"reps_and_weight","unit_system":"imperial","sets":[
						{"statistic":{"weight":"100","reps":"5"}},{"statistic":{"weight":"100","reps":"5"}}]}]}');
						END $$`,
						[],
					);
					const workoutEntitySchema = schema("workout");
					const statements = [
						buildWorkoutTemplateMigrationSql(schema("workout-template")),
						buildWorkoutMigrationSql(workoutEntitySchema),
						buildWorkoutCompletedEventMigrationSql({
							workoutEntitySchema,
							completedEventSchema: schema("workout-completed"),
						}),
						buildWorkoutSetEventMigrationSql(schema("workout-set")),
						buildWorkoutToTemplateRelationshipMigrationSql(schema("workout-to-workout-template")),
					];
					const run = () =>
						Effect.forEach(statements, (statement) => connection.executeRaw(statement, []), {
							discard: true,
						});
					yield* run();
					yield* run();
					expect(
						yield* connection.execute(
							`SELECT entity_id AS id,session_entity_id AS session,
						(properties->>'setOrder')::int AS position,(properties->>'weight')::float8 AS kg,(properties->>'reps')::int AS reps
						FROM event WHERE user_id='owner' ORDER BY position NULLS LAST`,
							[],
							undefined,
						),
					).toEqual([
						{ reps: 5, id: "press", position: 0, kg: 45.359237, session: "session" },
						{ reps: 5, id: "press", position: 1, kg: 45.359237, session: "session" },
						{ kg: null, reps: null, id: "session", session: null, position: null },
					]);
					expect(
						yield* connection.execute(
							`SELECT target_entity_id AS template FROM relationship
						WHERE source_entity_id='session' AND relationship_schema_slug='workout-to-workout-template'`,
							[],
							undefined,
						),
					).toEqual([{ template: "routine" }]);
					expect(
						yield* connection.execute(
							`SELECT entity_id FROM upgrade_outcome WHERE status='transferred' AND user_id='owner' ORDER BY entity_id`,
							[],
							undefined,
						),
					).toEqual([{ entity_id: "routine" }, { entity_id: "session" }]);
				}),
			),
	);
});
