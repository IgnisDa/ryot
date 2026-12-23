import type {
	EntityEditorSaveOutput,
	EntityEditorSaveRequest,
} from "@ryot-io/contract/modules/entities/editor";
import type {
	ImportEntityBody,
	SearchProviderEntitiesBody,
} from "@ryot-io/contract/modules/entity-providers/schemas";
import type { EntitySchemaReference } from "@ryot-io/contract/modules/plugins/references";
import type { SandboxProviderId } from "@ryot-io/contract/schema/brands";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import type { Recipe } from "@ryot-io/ryotql";
import {
	entityPickerEntitiesRecipe,
	entityPickerMaterializedRecipe,
	entityPickerSchemaRecipe,
} from "@ryot-io/ryotql-recipes/entity-picker";
import { providerEntityLinksRecipe } from "@ryot-io/ryotql-recipes/provider-entity-links";
import { providerSearchRecipe } from "@ryot-io/ryotql-recipes/provider-search";
import type { ProviderSearchResult } from "@ryot-io/ryotql-recipes/provider-search";
import { readAllPages } from "@ryot-io/ryotql/paging";
import { Context, Effect, Layer, Schema } from "effect";

import {
	AuthenticatedApi,
	bindAuthenticatedGroup,
	isDemoOperationProtectedError,
} from "#/api/authenticated";
import { isDeclaredEntitySaveFailure } from "#/api/entities";
import type { KernelRyotClient } from "#/api/ryot-client";
import type { ApiScope } from "#/api/scope";
import { demoProtectionMessage } from "#/modules/demo-protection";

export type ProviderSearchSummary = ProviderSearchResult["items"][number];

type ProviderAddClient = Pick<KernelRyotClient, "data">;

export class ProviderAddLoadError extends Schema.TaggedError<
	ProviderAddLoadError,
	{ readonly brand: unique symbol }
>()("ProviderAddLoadError", {
	cause: Schema.Unknown,
	stage: Schema.Literals([
		"links",
		"search",
		"import",
		"schema",
		"create",
		"options",
		"entities",
		"providers",
	]),
}) {}

const query = <A, E>(stage: ProviderAddLoadError["stage"], effect: Effect.Effect<A, E>) =>
	effect.pipe(Effect.mapError((cause) => new ProviderAddLoadError({ cause, stage })));

export class ProviderAddService extends Context.Service<ProviderAddService>()(
	"@ryot-io/kernel-client/modules/provider-add/service/ProviderAddService",
	{
		make: Effect.gen(function* () {
			const runEntityProviders = bindAuthenticatedGroup(yield* AuthenticatedApi, "entityProviders");
			const runEntities = bindAuthenticatedGroup(yield* AuthenticatedApi, "entities");
			const loadSchema = Effect.fn("ProviderAddService.loadSchema")(function* (
				client: ProviderAddClient,
				schema: EntitySchemaReference,
			) {
				return yield* query("schema", client.data.query(entityPickerSchemaRecipe({ schema }), {}));
			});
			const loadEntities = Effect.fn("ProviderAddService.loadEntities")(function* (
				client: ProviderAddClient,
				input: Parameters<typeof entityPickerEntitiesRecipe>[0] &
					Recipe.Arguments<ReturnType<typeof entityPickerEntitiesRecipe>> & {
						readonly after?: string;
						readonly limit?: number;
					},
			) {
				return yield* query(
					"entities",
					client.data.query(
						entityPickerEntitiesRecipe({ schema: input.schema }),
						{ query: input.query },
						{ pages: { entities: { after: input.after } } },
					),
				);
			});
			const loadMaterialized = Effect.fn("ProviderAddService.loadMaterialized")(function* (
				client: ProviderAddClient,
				input: Parameters<typeof entityPickerMaterializedRecipe>[0] &
					Recipe.Arguments<ReturnType<typeof entityPickerMaterializedRecipe>>,
			) {
				const recipe = entityPickerMaterializedRecipe({ schema: input.schema });
				const { items: rows } = yield* query(
					"links",
					readAllPages((after) =>
						client.data.query(
							recipe,
							{ providerId: input.providerId, externalIds: input.externalIds },
							{ pages: { materialized: { after } } },
						),
					),
				);
				return new Set(rows.map(({ externalId }) => externalId));
			});
			const createEntity = Effect.fn("ProviderAddService.createEntity")(function* (
				scope: ApiScope,
				payload: EntityEditorSaveRequest,
			) {
				return yield* runEntities(scope, (group) => group.saveEditor({ payload })).pipe(
					Effect.map(({ output }) => output),
					Effect.catch((cause) => {
						if (isDemoOperationProtectedError(cause)) {
							return Effect.succeed<EntityEditorSaveOutput>({
								kind: "invalid",
								reason: demoProtectionMessage,
							});
						}
						return isDeclaredEntitySaveFailure(cause)
							? Effect.succeed<EntityEditorSaveOutput>({
									kind: "invalid",
									reason: kernelMessage("client.provider-add.create.refused"),
								})
							: Effect.fail(new ProviderAddLoadError({ cause, stage: "create" }));
					}),
				);
			});
			const loadProviders = Effect.fn("ProviderAddService.loadProviders")(function* (
				client: ProviderAddClient,
				rootEntitySchema: EntitySchemaReference,
			) {
				return yield* client.data
					.query(providerSearchRecipe({ schema: rootEntitySchema }), {})
					.pipe(
						Effect.mapError((cause) => new ProviderAddLoadError({ cause, stage: "providers" })),
					);
			});
			const loadEntityLinks = Effect.fn("ProviderAddService.loadEntityLinks")(function* (
				client: ProviderAddClient,
				input: Parameters<typeof providerEntityLinksRecipe>[0] &
					Recipe.Arguments<ReturnType<typeof providerEntityLinksRecipe>>,
			) {
				const recipe = providerEntityLinksRecipe(input);
				const { items } = yield* query(
					"links",
					readAllPages((after) =>
						client.data.query(
							recipe,
							{ providerId: input.providerId, externalIds: input.externalIds },
							{ pages: { links: { after } } },
						),
					),
				);
				return items;
			});
			const loadSearchOptions = Effect.fn("ProviderAddService.loadSearchOptions")(function* (
				scope: ApiScope,
				providerId: SandboxProviderId,
			) {
				return yield* runEntityProviders(scope, (group) =>
					group.searchOptions({ payload: { providerId } }),
				).pipe(
					Effect.mapError(
						(error) => new ProviderAddLoadError({ stage: "options", cause: error.cause }),
					),
				);
			});
			const search = Effect.fn("ProviderAddService.search")(function* (
				scope: ApiScope,
				payload: SearchProviderEntitiesBody,
			) {
				return yield* runEntityProviders(scope, (group) => group.search({ payload })).pipe(
					Effect.mapError(
						(error) => new ProviderAddLoadError({ stage: "search", cause: error.cause }),
					),
				);
			});
			const startImport = Effect.fn("ProviderAddService.startImport")(function* (
				scope: ApiScope,
				payload: ImportEntityBody,
			) {
				return yield* runEntityProviders(scope, (group) => group.import({ payload })).pipe(
					Effect.mapError(
						(error) => new ProviderAddLoadError({ stage: "import", cause: error.cause }),
					),
				);
			});
			const pollImport = Effect.fn("ProviderAddService.pollImport")(function* (
				scope: ApiScope,
				jobId: string,
			) {
				return yield* runEntityProviders(scope, (group) =>
					group.getImportResult({ params: { jobId } }),
				).pipe(
					Effect.mapError(
						(error) => new ProviderAddLoadError({ stage: "import", cause: error.cause }),
					),
				);
			});

			return {
				search,
				loadSchema,
				pollImport,
				startImport,
				createEntity,
				loadEntities,
				loadProviders,
				loadEntityLinks,
				loadMaterialized,
				loadSearchOptions,
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
