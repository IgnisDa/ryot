import type { ProviderLibraryMembership } from "@ryot-io/contract/modules/entity-providers/schemas";
import {
	definitionKey,
	type EntitySchemaReference,
} from "@ryot-io/contract/modules/plugins/references";
import type { EntityId, SandboxProviderId } from "@ryot-io/contract/schema/brands";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import type { PickEntityOutcome } from "@ryot-io/plugin-client-contract";
import { renderSchemaAsset, useRyot, useSchemaAssetUpload } from "@ryot-io/plugin-client-sdk/react";
import type { EntityPickerSchema } from "@ryot-io/ryotql-recipes/entity-picker";
import { useRouteContext } from "@tanstack/react-router";
import { Effect } from "effect";
import { type ComponentProps, useEffect, useEffectEvent, useRef, useState } from "react";

import { useUsagePlace } from "#/modules/analytics/place";
import { useLibrarySearch } from "#/modules/library-search/use-library-search";
import { toGlobalHref } from "#/modules/plugins/catalog/location";
import { usePluginCatalog } from "#/modules/plugins/catalog/provider";
import { importProviderEntity } from "#/modules/provider-add/import-controller";
import { InlineEntityCreate } from "#/modules/provider-add/inline-create";
import { providerSearchOptionsQuery } from "#/modules/provider-add/options-query";
import {
	type ProviderEntityLinks,
	ProviderSearchPanel,
	type ProviderSummariesState,
} from "#/modules/provider-add/panel";
import { EntityPickPanel } from "#/modules/provider-add/pick-panel";
import { ProviderAddService } from "#/modules/provider-add/service";
import { useSchemaFileUpload } from "#/modules/ui/schema-form-upload";
import { SheetModal } from "#/modules/ui/sheet-modal";
import { ClientStorage } from "#/persistence/storage";

type EntityPickerView =
	{ readonly kind: "browse" } | { readonly name: string; readonly kind: "create" };

type EntityPickerModalState = {
	readonly providers: ProviderSummariesState;
	readonly selectedProviderId: undefined | SandboxProviderId;
};

type EntityPickerModalProps = {
	readonly onClose: () => void;
	readonly schema: EntitySchemaReference;
	/** Leaves the dialog for an item or for the page that creates one. */
	readonly onOpen: (href: string) => void;
	readonly initialQuery?: string | undefined;
	readonly library?: undefined | ProviderLibraryMembership;
	readonly onComplete?: (outcome: PickEntityOutcome) => void;
	readonly destination?: ComponentProps<typeof ProviderSearchPanel>["destination"];
};

export function EntityPickerModal(props: EntityPickerModalProps) {
	const t = useT();
	const uploadAsset = useSchemaAssetUpload();
	const ryot = useRyot();
	const uploadFile = useSchemaFileUpload();
	const place = useUsagePlace();
	const { scope, runtime } = useRouteContext({ from: "/_authenticated" });
	const entitySchemaSlug = props.schema.slug;
	const ownerPluginId =
		props.schema.owner.kind === "plugin" ? props.schema.owner.pluginId : undefined;
	const { catalog } = usePluginCatalog();
	const owner = catalog.find(
		(entry) => entry.pluginId === ownerPluginId && entry.health !== "incompatible",
	);
	const createRoute = owner?.createRoutes?.[entitySchemaSlug];
	const schemaKey = definitionKey("entity", props.schema.owner, entitySchemaSlug);
	const providerService = runtime.runSync(ProviderAddService);
	const clientStorage = runtime.runSync(ClientStorage);
	const changed = useRef(false);
	const mounted = useRef(true);
	const completed = useRef(false);
	const [query, setQuery] = useState(props.initialQuery ?? "");
	const own = useLibrarySearch({
		query,
		schema: props.schema,
		enabled: props.library !== undefined && query.trim() !== "",
	});
	const [view, setView] = useState<EntityPickerView>({ kind: "browse" });
	const [definition, setDefinition] = useState<EntityPickerSchema>(null);
	const [state, setState] = useState<EntityPickerModalState>({
		selectedProviderId: undefined,
		providers: { status: "loading" },
	});

	const loadProviderState = useEffectEvent(
		(schema: EntitySchemaReference, isActive: () => boolean) =>
			runtime.runPromise(
				Effect.gen(function* () {
					const [remembered, result, loadedDefinition] = yield* Effect.all(
						[
							clientStorage.getRememberedProvider(scope, schemaKey),
							providerService
								.loadProviders(ryot, schema)
								.pipe(
									Effect.match({
										onFailure: (): ProviderSummariesState => ({ status: "failed" }),
										onSuccess: (value): ProviderSummariesState => ({
											status: "ready",
											providers: value.items,
										}),
									}),
								),
							providerService
								.loadSchema(ryot, schema)
								.pipe(Effect.orElseSucceed((): EntityPickerSchema => null)),
						],
						{ concurrency: "unbounded" },
					);
					if (isActive()) {
						setState({ providers: result, selectedProviderId: remembered ?? undefined });
						setDefinition(loadedDefinition);
					}
				}),
			),
	);

	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
			if (changed.current) {
				runtime.runFork(ryot.mutationCompleted.refresh);
			}
		};
	}, [runtime, ryot]);

	useEffect(() => {
		let active = true;
		void loadProviderState(props.schema, () => active);
		return () => {
			active = false;
		};
	}, [props.schema]);

	const selectProvider = (providerId: SandboxProviderId) => {
		setState((current) => ({ ...current, selectedProviderId: providerId }));
		void runtime.runPromise(
			Effect.flatMap(ClientStorage, (storage) =>
				storage.setRememberedProvider(scope, schemaKey, providerId),
			),
		);
	};

	const search: ComponentProps<typeof ProviderSearchPanel>["search"] = (payload) =>
		providerService.search(scope, payload);
	const importEntity: ComponentProps<typeof ProviderSearchPanel>["importEntity"] = ({
		externalId,
		onProgress,
		providerId,
		entryEventSchemaSlug,
	}) =>
		importProviderEntity({
			onProgress,
			poll: (jobId) => providerService.pollImport(scope, jobId),
			start: providerService.startImport(scope, {
				externalId,
				providerId,
				...(entryEventSchemaSlug === undefined ? {} : { entryEventSchemaSlug }),
			}),
		});
	const loadEntityLinks: ComponentProps<typeof ProviderSearchPanel>["loadEntityLinks"] = (input) =>
		ownerPluginId === undefined
			? Effect.succeed(new Map())
			: providerService
					.loadEntityLinks(ryot, {
						...input,
						reference: { kind: "local", pluginId: ownerPluginId },
					})
					.pipe(
						Effect.map(
							(links): ProviderEntityLinks =>
								new Map(links.map((link) => [link.externalId, link.entityId])),
						),
					);
	const complete = (outcome: PickEntityOutcome) => {
		if (props.onComplete === undefined || completed.current) {
			return false;
		}
		completed.current = true;
		props.onComplete(outcome);
		return true;
	};
	const select = (entityId: EntityId) => {
		if (!mounted.current) {
			runtime.runFork(ryot.mutationCompleted.refresh);
			return;
		}
		changed.current = true;
		complete({ kind: "selected", entityIds: [entityId] });
	};
	const createThroughRoute = (name: string) => {
		if (owner === undefined || createRoute === undefined) {
			return;
		}
		const href = toGlobalHref(
			{
				path: createRoute,
				kind: "plugin-route",
				packageId: owner.packageId,
				search: name === "" ? "" : new URLSearchParams({ name }).toString(),
			},
			catalog,
		);
		if (href === undefined) {
			return;
		}
		complete({ kind: "create-requested" });
		props.onOpen(href);
	};
	const createInline =
		definition?.editor &&
		!definition.editor.relationships.some(({ direction }) => direction === "parent")
			? (name: string) => setView({ name, kind: "create" })
			: undefined;
	const create =
		createRoute === undefined || props.library === undefined ? createInline : createThroughRoute;
	const close = () => {
		if (!complete({ kind: "cancelled" })) {
			props.onClose();
		}
	};

	const openItem = (entityId: EntityId) => {
		complete({ kind: "cancelled" });
		props.onOpen(`/e/${encodeURIComponent(entityId)}`);
	};

	const renderContent = () => {
		if (view.kind === "create" && definition !== null) {
			return (
				<InlineEntityCreate
					schema={props.schema}
					definition={definition}
					uploadFile={uploadFile}
					initialName={view.name}
					uploadAsset={uploadAsset}
					renderAsset={renderSchemaAsset}
					onBack={() => setView({ kind: "browse" })}
					create={(request) => providerService.createEntity({ ...scope, place }, request)}
					onCreated={(entityId) => {
						setView({ kind: "browse" });
						select(entityId);
					}}
				/>
			);
		}
		if (props.library === undefined) {
			return (
				<EntityPickPanel
					search={search}
					onClose={close}
					onSelect={select}
					onCreate={create}
					importEntity={importEntity}
					providers={state.providers}
					initialQuery={props.initialQuery}
					onSelectProvider={selectProvider}
					selectedProviderId={state.selectedProviderId}
					loadEntities={(input) =>
						providerService.loadEntities(ryot, { ...input, schema: props.schema })
					}
					loadMaterialized={(input) =>
						providerService.loadMaterialized(ryot, { ...input, schema: props.schema })
					}
				/>
			);
		}
		return (
			<ProviderSearchPanel
				search={search}
				onClose={close}
				onQuery={setQuery}
				onImported={select}
				ownItems={own.items}
				onOpenItem={openItem}
				onCreateCustom={create}
				uploadFile={uploadFile}
				uploadAsset={uploadAsset}
				providers={state.providers}
				importEntity={importEntity}
				destination={props.destination}
				renderAsset={renderSchemaAsset}
				onSelectProvider={selectProvider}
				initialQuery={props.initialQuery}
				loadEntityLinks={loadEntityLinks}
				entitySchemaSlug={entitySchemaSlug}
				entryActions={props.library.entryActions}
				selectedProviderId={state.selectedProviderId}
				searchOptionsQuery={providerSearchOptionsQuery}
				relationshipSlug={props.library.relationshipSlug}
				librarySchemaSlug={props.library.librarySchemaSlug}
			/>
		);
	};

	return (
		<SheetModal
			onClose={close}
			label={
				props.library === undefined
					? t(
							definition === null
								? kernelMessage("client.provider-add.modal.choose-item")
								: kernelMessage("client.provider-add.modal.choose", { name: t(definition.name) }),
						)
					: t(kernelMessage("client.provider-add.modal.title"))
			}
		>
			{renderContent()}
		</SheetModal>
	);
}
