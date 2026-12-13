import { expect } from "bun:test";

import type { AutomationPolicyOutput } from "@ryot-io/contract/modules/automations/lifecycle";
import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { PluginNotFoundError } from "@ryot-io/contract/modules/plugins/schemas";
import { PluginPackageId, PluginRevisionId, UserId } from "@ryot-io/contract/schema/brands";
import {
	emptySandboxExecutionMetadata,
	fixtureManifest,
	manifestCatalogs,
} from "@ryot-io/contract/testing";
import type { PluginSourceTree } from "@ryot-io/plugin-archive/source";
import { column, field, rows, table } from "@ryot-io/ryotql";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { eq } from "drizzle-orm";
import { Context, Effect, Exit, Layer, Ref } from "effect";

import { AuthService } from "#modules/accounts/auth/service";
import { ObjectStorageService } from "#modules/assets/storage/object-storage";
import { UploadIntentsService } from "#modules/assets/uploads/intents";
import { LifecyclePolicies } from "#modules/automations/lifecycle/policies";
import { ScriptChangesLayer } from "#modules/changes/script-changes";
import { ChangeSets } from "#modules/changes/service";
import { userId as owner } from "#modules/relationships/lifecycle.test-support";
import { unavailableComputedQueriesLayer } from "#modules/ryotql/computed.test-support";
import { RyotQLService } from "#modules/ryotql/service";
import type { ScriptCall } from "#modules/scripts/executions/calls";
import { scriptCallResult, scriptCallsLayer } from "#modules/scripts/executions/calls.test-support";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";

import { PluginSourceBuilder } from "../builds/builder";
import { PluginConfigRevisions } from "../configuration/revisions";
import { PluginInstallationService } from "../installations/service";
import {
	retiringPluginServiceLayer,
	unavailableActivationRetirements,
} from "../installations/service.test-support";
import { revisionCompiledScripts } from "../packages/revision.test-support";
import { recordedAsBuilt } from "../source.test-support";
import { PluginWorkspaceService } from "../workspaces/service";
import { IntegrationOperationScopeResolver, OperationsService } from "./service";

const other = UserId.make("try-draft-other");
const manifestEntry = "manifest/plugin.ts";
const manifests = new Map<string, PluginManifest>();

/** A draft whose manifest module the test builder builds into `manifest`. */
const sourceOf = (manifest: PluginManifest): PluginSourceTree => {
	const token = `manifest-${manifests.size}`;
	manifests.set(token, manifest);
	return { [manifestEntry]: new TextEncoder().encode(token) };
};

const builderLayer = Layer.mergeAll(
	Layer.succeed(
		PluginSourceBuilder,
		PluginSourceBuilder.of({
			build: ({ tree }) => {
				const manifest = manifests.get(new TextDecoder().decode(tree[manifestEntry]));
				assert(manifest);
				return Effect.succeed({
					warnings: [],
					dependencySources: [],
					pluginPackage: recordedAsBuilt({
						manifest,
						compiledScripts: revisionCompiledScripts(manifest, "v1"),
						catalogs: manifestCatalogs(manifest, { "test.fixture": "Tracker" }),
					}),
				});
			},
		}),
	),
	Layer.mock(UploadIntentsService)({}),
	Layer.mock(ObjectStorageService)({}),
);

/** A plugin with a `task` operation over the fixture item type, guarded by a policy on its events. */
const trackerManifest = (
	slug: string,
	region: { readonly required: boolean } = { required: false },
): PluginManifest => {
	const fixture = fixtureManifest(PluginPackageId.make(`owner/${slug}`));
	return {
		...fixture,
		signalSchemas: [],
		relationshipSchemas: [],
		userSettingsSchema: {
			fields: { theme: { type: "string", description: "Theme", label: { key: "test.theme" } } },
		},
		configSchema: {
			unknownKeys: "strict",
			fields: {
				region: {
					type: "string",
					description: "Region",
					label: { key: "test.region" },
					...(region.required ? { validation: { required: true } } : {}),
				},
			},
		},
		operations: [
			{
				slug: "task",
				auth: "user",
				title: "Task",
				scriptSlug: "task",
				demoAccess: "allowed",
				input: { type: "object" },
				output: { type: "object" },
				description: "Track an item",
				hints: { idempotent: false, destructive: false },
			},
		],
		hooks: [
			{
				name: "Guard",
				slug: "guard",
				stage: "before",
				scriptSlug: "guard",
				targets: [
					{
						resource: "event",
						operation: "create",
						owner: { kind: "self" },
						eventSchemaSlug: "changed",
						entitySchemaSlug: "fixture-entity",
					},
				],
			},
		],
		scripts: [
			{
				...emptySandboxExecutionMetadata,
				slug: "task",
				name: "Task",
				kind: "operation",
				entry: "backend/task.sandbox.ts",
			},
			{
				...emptySandboxExecutionMetadata,
				slug: "guard",
				name: "Guard",
				kind: "automation",
				automationType: "policy",
				entry: "backend/guard.sandbox.ts",
				inputProjection: { event: { properties: ["value"] } },
			},
		],
	};
};

class TryDraftRuns extends Context.Service<
	TryDraftRuns,
	{
		readonly output: Ref.Ref<unknown>;
		readonly calls: Ref.Ref<ReadonlyArray<ScriptCall>>;
		readonly decision: Ref.Ref<AutomationPolicyOutput>;
	}
>()("@ryot-io/kernel-backend/modules/plugins/operations/try-draft.integration.test/TryDraftRuns") {}

const runsLayer = Layer.effect(
	TryDraftRuns,
	Effect.gen(function* () {
		return {
			output: yield* Ref.make<unknown>({ output: null }),
			calls: yield* Ref.make<ReadonlyArray<ScriptCall>>([]),
			decision: yield* Ref.make<AutomationPolicyOutput>({ action: "allow" }),
		};
	}),
);

/** Script runs answer the output the test set; every matched policy decides as the test set. */
const runtimeLayer = Layer.unwrap(
	Effect.map(TryDraftRuns, (runs) =>
		Layer.mergeAll(
			scriptCallsLayer((call) =>
				Ref.update(runs.calls, (all) => [...all, call]).pipe(
					Effect.andThen(Ref.get(runs.output)),
					Effect.map(scriptCallResult),
				),
			),
			ScriptChangesLayer.pipe(
				Layer.provide(
					Layer.effect(
						ChangeSets,
						Effect.gen(function* () {
							const { match } = yield* LifecyclePolicies;
							return yield* ChangeSets.make.pipe(
								Effect.provideService(
									LifecyclePolicies,
									LifecyclePolicies.of({
										match,
										run: ({ request: { items } }) =>
											Effect.map(Ref.get(runs.decision), (decision) => ({
												items: items.map(({ itemIdentity }) => ({ decision, itemIdentity })),
											})),
									}),
								),
							);
						}),
					),
				),
			),
		),
	),
);

const testLayer = Layer.mergeAll(
	OperationsService.layer,
	RyotQLService.layer.pipe(Layer.provide(unavailableComputedQueriesLayer)),
	PluginWorkspaceService.layer,
).pipe(
	Layer.provideMerge(
		Layer.mergeAll(
			runtimeLayer,
			Layer.mock(IntegrationOperationScopeResolver)({}),
			Layer.mock(AuthService)({ handler: () => Promise.reject(new Error("unused")) }),
		),
	),
	Layer.provideMerge(runsLayer),
	Layer.provideMerge(retiringPluginServiceLayer(builderLayer, unavailableActivationRetirements)),
);

/**
 * Creates `<slug>` and activates its first build into a ready installation, as its installation
 * lifecycle, which no job runs here, would leave it, then builds a second draft revision from `draft`.
 */
const builtDraft = (slug: string, draft = trackerManifest(slug)) =>
	Effect.gen(function* () {
		const service = yield* PluginWorkspaceService;
		const actor = { userId: owner, kind: "assistant" } as const;
		const created = yield* service.create(actor, { slug, tree: sourceOf(trackerManifest(slug)) });
		const { pluginId } = created;
		const first = yield* service.build(owner, { pluginId, draftRevision: created.draftRevision });
		assert(first.build.status === "built");
		const review = yield* service.review(owner, { pluginId, draftRevision: 1 });
		const activated = yield* service.activate(owner, {
			pluginId,
			approver: true,
			draftRevision: 1,
			approved: review === null ? undefined : { impact: review.impact, changes: review.changes },
		});
		expect(activated.status).toBe("active");
		yield* Effect.flatMap(DatabaseSession, (session) =>
			session.run((db) =>
				db
					.update(tables.pluginInstallation)
					.set({ health: "ready", isInitialized: true })
					.where(eq(tables.pluginInstallation.pluginId, pluginId)),
			),
		);
		const written = yield* service.writeFiles(actor, {
			pluginId,
			files: sourceOf(draft),
			expectedDraftRevision: 1,
		});
		const built = yield* service.build(owner, { pluginId, draftRevision: written.draftRevision });
		assert(built.build.status === "built");
		return { pluginId, revisionId: built.build.revisionId, draftRevision: written.draftRevision };
	});

const tryTask = (
	draft: { readonly pluginId: string; readonly draftRevision: number },
	output: unknown,
	userId = owner,
) =>
	Effect.gen(function* () {
		yield* Ref.set((yield* TryDraftRuns).output, output);
		return yield* (yield* OperationsService).tryDraft({
			userId,
			payload: {},
			operationSlug: "task",
			pluginId: draft.pluginId,
			draftRevision: draft.draftRevision,
		});
	});

const trackedItem = {
	entity: {
		properties: {},
		name: "Tracked",
		target: { kind: "create" },
		entitySchemaSlug: "fixture-entity",
	},
	events: {
		changes: [
			{
				kind: "create",
				itemIdentity: "event",
				entity: { kind: "root" },
				eventSchemaSlug: "changed",
				properties: { value: "Saved" },
			},
		],
	},
};

const storedItems = (pluginId: string) =>
	Effect.flatMap(DatabaseSession, (session) =>
		session.run((db) =>
			db
				.select({ id: tables.entity.id })
				.from(tables.entity)
				.where(eq(tables.entity.entitySchemaPluginId, pluginId)),
		),
	);

const installationOf = (pluginId: string) =>
	Effect.flatMap(DatabaseSession, (session) =>
		session.run((db) =>
			db
				.select({
					id: tables.pluginInstallation.id,
					settings: tables.pluginInstallation.userSettings,
				})
				.from(tables.pluginInstallation)
				.where(eq(tables.pluginInstallation.pluginId, pluginId)),
		),
	).pipe(
		Effect.map(([installation]) => {
			assert(installation);
			return installation;
		}),
	);

layer(testLayer)("plugin draft dry runs", (test) => {
	test.effect(
		"counts a draft's item, event and settings changes under its dry run and writes none of them",
		() =>
			Effect.gen(function* () {
				const draft = yield* builtDraft("dry-run-counts");
				const result = yield* tryTask(draft, {
					output: { tracked: true },
					changes: { ...trackedItem, settings: { theme: "dark" } },
				});
				expect(result).toMatchObject({
					status: "completed",
					output: { tracked: true },
					changes: {
						status: "valid",
						counts: [
							{ count: 1, part: "entity" },
							{ count: 1, part: "events.creates" },
							{ count: 1, part: "settings" },
						],
					},
				});
				const [call] = yield* Ref.get((yield* TryDraftRuns).calls);
				expect(call?.principal.subject).toEqual({ type: "user", dryRun: true, userId: owner });
				expect(call?.principal.pluginRevision?.revisionId).toBe(
					PluginRevisionId.make(draft.revisionId),
				);
				expect(yield* storedItems(draft.pluginId)).toEqual([]);
				expect((yield* installationOf(draft.pluginId)).settings).toEqual({});
			}),
		testTimeout,
	);

	test.effect(
		"fails a dry run whose change the active plugin's policy rejects",
		() =>
			Effect.gen(function* () {
				const draft = yield* builtDraft("dry-run-policy");
				const runs = yield* TryDraftRuns;
				yield* Ref.set(runs.decision, { action: "reject", reason: { key: "test.declined" } });
				const result = yield* tryTask(draft, { output: null, changes: trackedItem }).pipe(
					Effect.ensuring(Ref.set(runs.decision, { action: "allow" })),
				);
				expect(result).toMatchObject({
					status: "failed",
					error: { _tag: "PluginOperationRejected" },
				});
				expect(yield* storedItems(draft.pluginId)).toEqual([]);
			}),
		testTimeout,
	);

	test.effect(
		"configures an installed plugin's draft from its installation, and fails a draft that config does not satisfy",
		() =>
			Effect.gen(function* () {
				const slug = "dry-run-config";
				const draft = yield* builtDraft(slug, trackerManifest(slug, { required: true }));
				expect(yield* tryTask(draft, { output: null })).toMatchObject({
					status: "failed",
					error: { _tag: "PluginRequestError", reason: { code: "validation-failed" } },
				});

				const installation = yield* installationOf(draft.pluginId);
				yield* (yield* PluginInstallationService).updateInstallation(owner, installation.id, {
					config: { region: "eu" },
				});
				const runs = yield* TryDraftRuns;
				yield* Ref.set(runs.calls, []);
				expect(yield* tryTask(draft, { output: null })).toMatchObject({ status: "completed" });
				const [call] = yield* Ref.get(runs.calls);
				const revision = call?.principal.pluginRevision;
				assert(revision);
				expect(
					yield* (yield* PluginConfigRevisions).read({
						ownerUserId: owner,
						pluginInstallationId: null,
						id: revision.configRevisionId,
						pluginRevisionId: draft.revisionId,
					}),
				).toEqual({ region: "eu" });
			}),
		testTimeout,
	);

	test.effect(
		"refuses another user a dry run of the draft and reads through it",
		() =>
			Effect.gen(function* () {
				const draft = yield* builtDraft("dry-run-owner");
				yield* Effect.flatMap(DatabaseSession, (session) =>
					session.run((db) =>
						db
							.insert(tables.user)
							.values({ id: other, name: "Other", email: "other@example.test" })
							.onConflictDoNothing(),
					),
				);
				assertExitFails(
					yield* Effect.exit(tryTask(draft, { output: null }, other)),
					new PluginNotFoundError({
						reason: { code: "plugin-not-found", pluginId: draft.pluginId },
					}),
				);

				const item = table("entity", "item");
				const source = {
					kind: "plugin-draft",
					pluginId: draft.pluginId,
					revisionId: draft.revisionId,
					draftRevision: draft.draftRevision,
					source: {
						kind: "inline",
						document: {
							queries: { items: rows(item, { fields: [field("id", column(item, "id"))] }) },
						},
					},
				} as const;
				const ryotql = yield* RyotQLService;
				const read = (userId: UserId) =>
					Effect.exit(ryotql.executeForUser(userId, null, "kernel", { source }, "internal"));
				expect(Exit.isSuccess(yield* read(owner))).toBe(true);
				expect(Exit.isFailure(yield* read(other))).toBe(true);
			}),
		testTimeout,
	);
});
