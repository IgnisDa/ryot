import { expect } from "bun:test";

import { BunCrypto } from "@effect/platform-bun";
import type { CurrentUserValue } from "@ryot-io/contract/auth-middleware";
import { ImportRunId, IntegrationId, UserId } from "@ryot-io/contract/schema/brands";
import { entitlementRequired, type Entitlements } from "@ryot-io/contract/schema/entitlement";
import { UTC } from "@ryot-io/contract/schema/time-zone";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { sortBy } from "@ryot-io/ts-utils/lodash";
import { layer } from "@voila.dev/effect-bun-test";
import { eq } from "drizzle-orm";
import { Context, Effect, Layer, Ref, Schema } from "effect";
import { WorkflowEngine } from "effect/workflow/WorkflowEngine";

import { DataImportAdmission } from "#modules/imports/data-admission";
import { IntegrationIngestion } from "#modules/imports/integration-ingestion";
import { IngestionRetirement } from "#modules/imports/retirement-service";
import { ImportsService } from "#modules/imports/service";
import { IntegrationsRepository } from "#modules/integrations/repository";
import { IntegrationsService } from "#modules/integrations/service";
import { OAuthConnectionsService } from "#modules/oauth-connections/service";
import { IngestionReadinessService } from "#modules/plugins/catalog/readiness-service";
import { PluginRuntimeResolver } from "#modules/plugins/catalog/runtime-resolver";
import { SourceCatalog } from "#modules/plugins/catalog/sources";
import {
	installRevisionPackage,
	revisionDatabaseLayer,
	revisionPackage,
	revisionScripts,
} from "#modules/plugins/packages/revision.test-support";
import type { ScriptCall } from "#modules/scripts/executions/calls";
import { scriptCallResult, scriptCallsLayer } from "#modules/scripts/executions/calls.test-support";
import { SandboxRepository } from "#modules/scripts/registry/repository";
import { DatabaseSession } from "#platform/db/session";
import { entitlementsLayer } from "#platform/entitlements.test-support";
import { JobQueue } from "#platform/jobs/queue";
import * as tables from "#schema/tables/combined";
import { makeAppConfigLayer, makeWorkflowEngine } from "#testing/effect";

import { BrowserSourcesService } from "./service";

const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));

const owner: CurrentUserValue = {
	image: null,
	name: "Owner",
	id: UserId.make("owner"),
	email: "owner@example.test",
	preferences: {
		weekStart: null,
		interfaceLocale: null,
		contentLanguage: null,
		reportingTimeZone: UTC,
		ratingScale: "hundred",
		disableIntegrations: false,
	},
};

const browserPackage = (slug: string) => {
	const plugin = revisionPackage(slug);
	const recognition = {
		capabilities: [],
		runtimeImports: [],
		name: "Page recognition",
		oauthConnectionFields: [],
		executableDependencies: [],
		slug: `${slug}.recognition`,
		requiredPluginConfigKeys: [],
		optionalPluginConfigKeys: [],
		kind: "page-recognition" as const,
		entry: "backend/recognition.sandbox.ts",
	};
	const manifest = {
		...plugin.manifest,
		scripts: [...plugin.manifest.scripts, recognition],
		integrationProviders: [
			{
				url: "path" as const,
				slug: `${slug}-pages`,
				lot: "browser" as const,
				page: ["title" as const],
				scriptSlug: `${slug}.workflow`,
				settingsSchema: { fields: {} },
				recognize: `${slug}.recognition`,
				name: { key: "test.integration" },
				description: { key: "test.integration" },
				observe: { minimumSeconds: 30, kind: "activity" as const },
			},
		],
	};
	return {
		...plugin,
		manifest,
		recordedManifest: manifest,
		scripts: revisionScripts(manifest, "v1"),
	};
};

type Delivery = Parameters<IntegrationIngestion["Service"]["admitDelivery"]>[1];

class Recorded extends Context.Service<
	Recorded,
	{
		readonly output: Ref.Ref<unknown>;
		readonly calls: Ref.Ref<ReadonlyArray<ScriptCall>>;
		readonly deliveries: Ref.Ref<ReadonlyArray<Delivery>>;
	}
>()("@ryot-io/kernel-backend/modules/browser-sources/service.integration.test/Recorded") {}

const recordedLayer = Layer.effect(
	Recorded,
	Effect.gen(function* () {
		return {
			output: yield* Ref.make<unknown>(null),
			calls: yield* Ref.make<ReadonlyArray<ScriptCall>>([]),
			deliveries: yield* Ref.make<ReadonlyArray<Delivery>>([]),
		};
	}),
);

const recordingLayer = Layer.unwrap(
	Effect.map(Recorded, (recorded) =>
		Layer.merge(
			scriptCallsLayer((call) =>
				Ref.update(recorded.calls, (all) => [...all, call]).pipe(
					Effect.andThen(Ref.get(recorded.output)),
					Effect.map(scriptCallResult),
				),
			),
			Layer.mock(IntegrationIngestion)({
				admitDelivery: (integration, delivery) =>
					Ref.update(recorded.deliveries, (all) => [...all, delivery]).pipe(
						Effect.as({
							release: false,
							userId: integration.userId,
							runId: ImportRunId.make("run"),
						}),
					),
			}),
		),
	),
);

const testLayer = (entitlements: Entitlements) =>
	Layer.fresh(
		BrowserSourcesService.layer.pipe(
			Layer.provideMerge(IntegrationsService.layer),
			Layer.provideMerge(
				Layer.mergeAll(
					SandboxRepository.layer,
					SourceCatalog.layer,
					PluginRuntimeResolver.layer,
					IntegrationsRepository.layer,
					Layer.mock(ImportsService)({}),
					Layer.mock(DataImportAdmission)({}),
					Layer.mock(IngestionRetirement)({}),
					Layer.mock(OAuthConnectionsService)({}),
					Layer.mock(IngestionReadinessService)({}),
					Layer.mock(JobQueue)({}),
					entitlementsLayer(entitlements),
					Layer.succeed(WorkflowEngine, makeWorkflowEngine()),
				),
			),
			Layer.provideMerge(recordingLayer),
			Layer.provideMerge(recordedLayer),
			Layer.provideMerge(BunCrypto.layerSecureRandom),
			Layer.provide(makeAppConfigLayer()),
			Layer.provideMerge(revisionDatabaseLayer),
		),
	);

const install = Effect.fn(function* (slug: string) {
	const installed = yield* installRevisionPackage(browserPackage(slug), owner.id);
	const repository = yield* IntegrationsRepository;
	const integration = {
		name: null,
		userId: owner.id,
		isDisabled: false,
		minimumProgress: "0",
		providerSpecifics: {},
		maximumProgress: "100",
		pluginInstallationId: installed.installation.id,
		extraSettings: { disableOnContinuousErrors: false },
	};
	const database = yield* DatabaseSession;
	const browser = yield* database.transaction(
		repository.createForUser({ ...integration, lot: "browser", provider: `${slug}-pages` }),
	);
	const webhook = yield* database.transaction(
		repository.createForUser({ ...integration, lot: "sink", provider: `${slug}-pages` }),
	);
	return { ...installed, browser: browser.id, webhook: webhook.id };
});

const page = {
	title: "An article",
	headings: ["Private heading"],
	url: "https://reading.example/articles/1?token=secret",
};
const declaredPage = { title: "An article", url: "https://reading.example/articles/1" };

layer(testLayer([]))("browser integrations without Pro", (test) => {
	test.effect(
		"takes nothing for a provider that declares no entitlement",
		() =>
			Effect.gen(function* () {
				const { browser } = yield* install("unpaid");
				const service = yield* BrowserSourcesService;
				expect((yield* service.configuration(owner)).integrations).toMatchObject([
					{ id: browser, blocked: "entitlement-required" },
				]);
				expect(yield* Effect.flip(service.recognize(owner.id, browser, page))).toEqual(
					entitlementRequired("pro"),
				);
			}),
		testTimeout,
	);
});

layer(testLayer(["pro"]))("browser integrations", (test) => {
	test.effect(
		"tells a browser what each integration observes and why one takes nothing",
		() =>
			Effect.gen(function* () {
				const { browser, pluginId } = yield* install("notes");
				const service = yield* BrowserSourcesService;
				const integrations = yield* IntegrationsService;
				const text = { namespace: pluginId, key: "test.integration" };
				const configuration = yield* service.configuration(owner);
				expect(configuration).toEqual({
					account: { name: "Owner" },
					integrations: [
						{
							name: null,
							id: browser,
							url: "path",
							blocked: null,
							provider: text,
							page: ["title"],
							recognizes: true,
							excludedSites: [],
							description: text,
							observe: { kind: "activity", minimumSeconds: 30 },
							plugin: { namespace: pluginId, key: "test.fixture" },
						},
					],
				});
				yield* integrations.update(owner.id, browser, {
					isDisabled: true,
					excludedSites: ["bank.example"],
				});
				expect((yield* service.configuration(owner)).integrations).toMatchObject([
					{ blocked: "integration-disabled", excludedSites: ["bank.example"] },
				]);
				expect(
					(yield* service.configuration({ ...owner, id: UserId.make("recipient") })).integrations,
				).toEqual([]);
			}),
		testTimeout,
	);

	test.effect(
		"asks the plugin about only the declared page facts and marks its label as the plugin's",
		() =>
			Effect.gen(function* () {
				const { browser, pluginId, revisionId } = yield* install("reader");
				const recorded = yield* Recorded;
				const service = yield* BrowserSourcesService;
				yield* Ref.set(recorded.output, {
					subject: { article: 1 },
					label: { key: "test.article", params: { title: "An article" } },
				});
				expect(yield* service.recognize(owner.id, browser, page)).toEqual({
					subject: { article: 1 },
					label: { namespace: pluginId, key: "test.article", params: { title: "An article" } },
				});
				const call = (yield* Ref.get(recorded.calls)).at(-1);
				assert(call);
				expect(call.input).toEqual({ page: declaredPage });
				expect(call.principal).toMatchObject({
					pluginRevision: { revisionId },
					scriptSlug: "reader.recognition",
					subject: { type: "user", userId: owner.id, integrationId: browser },
				});

				yield* Ref.set(recorded.output, { label: "x", unexpected: true });
				expect(yield* Effect.flip(service.recognize(owner.id, browser, page))).toMatchObject({
					_tag: "PageRecognitionFailed",
				});
			}),
		testTimeout,
	);

	test.effect(
		"delivers only the declared address of a recognized page under the browser's submission key",
		() =>
			Effect.gen(function* () {
				const { browser } = yield* install("visits");
				const recorded = yield* Recorded;
				const integrations = yield* IntegrationsService;
				const observation = {
					activeSeconds: 40,
					kind: "activity" as const,
					startedAt: "2026-01-01T10:00:00.000Z",
					observedAt: "2026-01-01T10:01:00.000Z",
					id: "0194f0a5-7c2e-7a5b-8a3c-0d1e2f3a4b5c",
				};
				yield* integrations.deliverFromBrowser(owner.id, browser, {
					submissionKey: "batch-1",
					body: { observations: [{ ...observation, page }] },
				});
				const delivery = (yield* Ref.get(recorded.deliveries)).at(-1);
				assert(delivery);
				expect(delivery).toMatchObject({
					submissionKey: "batch-1",
					contentType: "application/json",
				});
				expect(yield* decodeJson(delivery.rawBody)).toEqual({
					observations: [{ ...observation, page: { url: declaredPage.url } }],
				});
			}),
		testTimeout,
	);

	test.effect(
		"keeps browsers to their owner's browser integrations",
		() =>
			Effect.gen(function* () {
				const { browser, webhook } = yield* install("guarded");
				const integrations = yield* IntegrationsService;
				const body = { observations: [] };
				for (const [userId, integrationId] of [
					[owner.id, webhook],
					[UserId.make("recipient"), browser],
					[owner.id, IntegrationId.make("missing")],
				] as const) {
					const refusals = [
						yield* Effect.flip(
							integrations.deliverFromBrowser(userId, integrationId, {
								body,
								submissionKey: "key",
							}),
						),
						yield* Effect.flip(
							integrations.setBrowserSiteExcluded({
								userId,
								integrationId,
								excluded: true,
								site: "example.com",
							}),
						),
					];
					for (const refusal of refusals) {
						expect(refusal).toMatchObject({ _tag: "IntegrationNotFoundError" });
					}
				}
			}),
		testTimeout,
	);

	test.effect(
		"keeps every site that browsers exclude at the same time, up to the limit",
		() =>
			Effect.gen(function* () {
				const { browser } = yield* install("excluding");
				const integrations = yield* IntegrationsService;
				const change = (site: string, excluded: boolean) =>
					integrations.setBrowserSiteExcluded({
						site,
						excluded,
						userId: owner.id,
						integrationId: browser,
					});
				const sites = Array.from({ length: 5 }, (_, index) => `site-${index}.example`);
				yield* Effect.forEach(sites, (site) => change(site, true), { concurrency: "unbounded" });
				expect(sortBy(yield* change("site-0.example", true), (site) => site)).toEqual(sites);
				expect(sortBy(yield* change("site-0.example", false), (site) => site)).toEqual(
					sites.slice(1),
				);

				const full = Array.from({ length: 500 }, (_, index) => `full-${index}.example`);
				yield* (yield* DatabaseSession).run((db) =>
					db
						.update(tables.integration)
						.set({ excludedSites: full })
						.where(eq(tables.integration.id, browser)),
				);
				expect(yield* Effect.flip(change("one-more.example", true))).toMatchObject({
					_tag: "ExcludedSitesFull",
				});
				expect(yield* change("full-0.example", true)).toHaveLength(500);
			}),
		testTimeout,
	);
});
