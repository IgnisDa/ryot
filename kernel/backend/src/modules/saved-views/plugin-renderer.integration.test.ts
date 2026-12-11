import { expect } from "bun:test";

import { CreateSavedViewBody } from "@ryot-io/contract/modules/saved-views/schemas";
import { SavedViewId, UserId } from "@ryot-io/contract/schema/brands";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, Layer, Schema } from "effect";

import { EntitiesRepository } from "#modules/entities/repository";
import { ClientArtifactGrantServiceLive } from "#modules/pages/bundles/layer";
import { PagesService } from "#modules/pages/preparation/service";
import { runtimeImagePagesLayer } from "#modules/pages/preparation/service.test-support";
import { PluginCatalogInvalidator } from "#modules/plugins/catalog/events";
import {
	installRevisionPackage,
	revisionClientPackage,
	revisionDatabaseLayer,
	revisionPackage,
} from "#modules/plugins/packages/revision.test-support";
import { TransientValues } from "#platform/transient-values";
import { makeAppConfigLayer } from "#testing/effect";

import { SavedViewsRepository } from "./repository";
import { SavedViewsService } from "./service";

const owner = { id: UserId.make("owner") };
const recipient = { id: UserId.make("recipient") };

const summary = revisionClientPackage(revisionPackage("summary"), {
	homeView: null,
	exports: {
		summary: {
			kind: "page",
			entry: "client/summary.tsx",
			automaticEntityPresentations: false,
			settingsSchema: {
				unknownKeys: "strict",
				fields: {
					title: {
						type: "string",
						description: "Title",
						label: { key: "test.title" },
						validation: { required: true },
					},
				},
			},
		},
	},
});

const services = Layer.mergeAll(SavedViewsService.layer, runtimeImagePagesLayer).pipe(
	Layer.provideMerge(
		Layer.mergeAll(
			SavedViewsRepository.layer,
			EntitiesRepository.layer,
			PluginCatalogInvalidator.layer,
			ClientArtifactGrantServiceLive,
		),
	),
	Layer.provideMerge(TransientValues.layer),
	Layer.provideMerge(makeAppConfigLayer()),
	Layer.provideMerge(revisionDatabaseLayer),
);

const createBody = (pluginId: string) =>
	Schema.decodeEffect(CreateSavedViewBody)({
		icon: "chart",
		name: "Summary",
		dataSources: null,
		settings: { title: "This week" },
		renderer: { pluginId, kind: "plugin", exportName: "summary" },
	});

layer(services)((test) => {
	test.effect(
		"creates a saved view rendered by a private plugin export and prepares it",
		() =>
			Effect.gen(function* () {
				const plugin = yield* installRevisionPackage(summary, owner.id);
				const savedViews = yield* SavedViewsService;
				const view = yield* savedViews.create(owner, yield* createBody(plugin.pluginId));

				const prepared = yield* (yield* PagesService).prepare(owner, {
					kind: "saved-view",
					reference: { kind: "custom", savedViewId: SavedViewId.make(view.id) },
				});
				expect(prepared.context.renderer).toEqual({
					kind: "plugin",
					exportName: "summary",
					pluginId: plugin.pluginId,
				});
				expect(prepared.context.settings).toEqual({ title: "This week" });
				expect(prepared.context.view).toEqual({ icon: "chart", name: "Summary" });
				expect(prepared.identity).toMatchObject({
					kind: "plugin-saved-view",
					pluginId: plugin.pluginId,
					installationId: plugin.installation.id,
				});
				expect(
					prepared.context.contributors.flatMap((contributor) =>
						contributor.kind === "plugin" ? [[contributor.pluginId, contributor.revisionId]] : [],
					),
				).toContainEqual([plugin.pluginId, plugin.revisionId]);

				const refused = yield* Effect.flip(
					savedViews.create(recipient, yield* createBody(plugin.pluginId)),
				);
				expect(refused._tag).toBe("SavedViewBadRequest");
			}),
		testTimeout,
	);
});
