import { expect } from "bun:test";

import {
	ContentReportNotFound,
	ContentReportSubjectNotFound,
} from "@ryot-io/contract/modules/content-reports/schemas";
import { EntityId, UserId } from "@ryot-io/contract/schema/brands";
import { column, defineRecipe, selectedField, selectedRows, table } from "@ryot-io/ryotql";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { sortBy } from "@ryot-io/ts-utils/lodash";
import { layer } from "@voila.dev/effect-bun-test";
import { eq } from "drizzle-orm";
import { Context, Effect, Layer, Result } from "effect";

import {
	installRevisionPackage,
	revisionDatabaseLayer,
	revisionPackage,
	revisionScripts,
} from "#modules/plugins/packages/revision.test-support";
import { RyotQLEngine } from "#modules/ryotql/engine";
import { DatabaseSession } from "#platform/db/session";
import { user } from "#schema/tables/auth";
import { contentReport, contentReportTotal } from "#schema/tables/content-reports";
import { entity } from "#schema/tables/entities";
import { makeAppConfigLayer } from "#testing/effect";

import { ContentReportsServiceLive } from "./layer";
import { ContentReportsRepository } from "./repository";
import { ContentReportsService } from "./service";

const reporter = UserId.make("reporter");
const neighbour = UserId.make("neighbour");

const entityIds = (() => {
	const source = table("entity", "entity");
	return defineRecipe({
		map: ({ entities }) => Result.succeed(entities.items.map((row) => row.id)),
		queries: {
			entities: selectedRows(source, {
				limit: 10,
				selection: { id: selectedField(column(source, "id"), EntityId) },
			}),
		},
	});
})();

class Fixture extends Context.Service<Fixture, { readonly pluginId: string }>()(
	"@ryot-io/kernel-backend/modules/content-reports/service.integration.test/Fixture",
) {}

const fixtureLayer = Layer.unwrap(
	Effect.gen(function* () {
		const base = revisionPackage("content-reports-catalog", "one", "title");
		const installed = yield* installRevisionPackage({
			...base,
			scripts: revisionScripts(base.manifest, "one"),
		});
		return Layer.mergeAll(
			RyotQLEngine.layer,
			ContentReportsServiceLive,
			ContentReportsRepository.layer,
			Layer.succeed(Fixture, { pluginId: installed.pluginId }),
		);
	}),
).pipe(Layer.provideMerge(revisionDatabaseLayer));

const seed = Effect.fnUntraced(function* () {
	const { pluginId } = yield* Fixture;
	const session = yield* DatabaseSession;
	yield* session.run((db) =>
		db.insert(user).values([
			{ id: reporter, name: "Reporter", email: "reporter@example.test" },
			{ id: neighbour, name: "Neighbour", email: "neighbour@example.test" },
		]),
	);
	yield* session.run((db) =>
		db
			.insert(entity)
			.values([
				...["shared", "other"].map((id) => ({
					id,
					externalId: id,
					providerId: null,
					name: `Title ${id}`,
					entitySchemaSlug: "title",
					entitySchemaPluginId: pluginId,
				})),
				{
					id: "private",
					userId: reporter,
					name: "Title private",
					entitySchemaSlug: "title",
					entitySchemaPluginId: pluginId,
				},
			]),
	);
});

const visibleTo = Effect.fnUntraced(function* (userId: UserId) {
	const response = yield* (yield* RyotQLEngine).execute(
		{
			userId,
			type: "user",
			language: null,
			restricted: false,
			audience: "kernel",
			accessClass: "standard",
		},
		{ arguments: {}, source: { kind: "inline", document: entityIds.document } },
		"screen",
	);
	assert(response.kind === "document");
	return sortBy(Result.getOrThrow(entityIds.decode(response.response)));
});

const reports = Effect.fnUntraced(function* () {
	const rows = yield* (yield* DatabaseSession).run((db) =>
		db.select().from(contentReport).orderBy(contentReport.createdAt),
	);
	return rows;
});

layer(fixtureLayer.pipe(Layer.provide(makeAppConfigLayer())))((test) => {
	test.effect(
		"hides a reported title for the reporter until they show it again, and for everyone once resolved",
		() =>
			Effect.gen(function* () {
				yield* seed();
				const service = yield* ContentReportsService;

				yield* service.flagEntity(reporter, {
					hide: true,
					entityId: EntityId.make("shared"),
					report: { reason: "sexual", details: "Explicit cover" },
				});
				expect(yield* visibleTo(reporter)).toEqual<string[]>(["other", "private"]);
				expect(yield* visibleTo(neighbour)).toEqual<string[]>(["other", "shared"]);
				const [report] = yield* reports();
				expect(report).toMatchObject({
					status: "open",
					reason: "sexual",
					entityId: "shared",
					reporterId: reporter,
					subjectKind: "entity",
					subjectDetail: "title",
					details: "Explicit cover",
					subjectName: "Title shared",
				});

				yield* service.showEntity(reporter, EntityId.make("shared"));
				expect(yield* visibleTo(reporter)).toEqual<string[]>(["other", "private", "shared"]);

				assert(report);
				yield* service.review(report.id, { decision: "resolved" });
				expect(yield* visibleTo(neighbour)).toEqual<string[]>(["other"]);
				expect(yield* visibleTo(reporter)).toEqual<string[]>(["other", "private"]);
				expect((yield* reports())[0]?.status).toBe("resolved");
				expect(
					yield* Effect.flip(service.review(report.id, { decision: "dismissed" })),
				).toBeInstanceOf(ContentReportNotFound);
			}),
		testTimeout,
	);

	test.effect(
		"keeps a dismissed title visible and refuses titles that are not shared",
		() =>
			Effect.gen(function* () {
				const service = yield* ContentReportsService;
				yield* service.flagEntity(reporter, {
					hide: false,
					entityId: EntityId.make("other"),
					report: { reason: "misleading" },
				});
				const report = (yield* reports()).find((row) => row.entityId === "other");
				assert(report);
				yield* service.review(report.id, { decision: "dismissed" });
				expect(yield* visibleTo(neighbour)).toEqual<string[]>(["other"]);
				const [dismissed] = yield* (yield* DatabaseSession).run((db) =>
					db.select().from(contentReport).where(eq(contentReport.id, report.id)),
				);
				expect(dismissed?.status).toBe("dismissed");
				const session = yield* DatabaseSession;
				yield* session.run((db) =>
					db
						.update(contentReport)
						.set({ resolvedAt: new Date(0) })
						.where(eq(contentReport.id, report.id)),
				);
				yield* service.expireReports;
				yield* service.expireReports;
				expect((yield* reports()).map((row) => row.status)).toEqual(["resolved"]);
				expect(yield* session.run((db) => db.select().from(contentReportTotal))).toEqual([
					{ total: 1, status: "dismissed", reason: "misleading", subjectKind: "entity" },
				]);

				for (const entityId of ["private", "missing"]) {
					expect(
						yield* Effect.flip(
							service.flagEntity(reporter, { hide: true, entityId: EntityId.make(entityId) }),
						),
					).toBeInstanceOf(ContentReportSubjectNotFound);
				}
			}),
		testTimeout,
	);
});
