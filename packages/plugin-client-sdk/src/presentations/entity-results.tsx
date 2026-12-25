import type { EntityPresentationPayload } from "@ryot-io/contract/modules/entities/presentation";
import type { EntitySyncState } from "@ryot-io/contract/modules/entities/schemas";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import { formatDisplayText } from "@ryot-io/i18n/format";
import type { Formatters } from "@ryot-io/i18n/formatters";
import type { Message } from "@ryot-io/i18n/message";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	Button,
	captionedFrameClass,
	type ItemSelection,
	resultCardClass,
	resultFrameClass,
	ResultSkeleton,
	resultsLayoutClasses,
	SelectableItem,
	StatusMessage,
} from "@ryot-io/plugin-ui-sdk";
import {
	EntityArtWell,
	entityArtworkClassName,
	fieldSyncState,
	isTitleProvisional,
	SettleHighlight,
	SyncPip,
} from "@ryot-io/plugin-ui-sdk/sync";
import { createListeners } from "@ryot-io/ts-utils/listeners";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import {
	Component,
	type ComponentType,
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";

import { isComponentType } from "../component-type";
import {
	NavigationEnabledContext,
	PluginLink,
	usePluginScreenSurface,
} from "../navigation/routing";
import { useEntityRefresh } from "../refresh/entity-hooks";
import { usePageRefreshRequest } from "../refresh/page-registry";
import { useEntitySchemaName } from "./schema-names";

export type EntityResultsLayout = "grid" | "list";

export type EntityPresentationSource = Readonly<Record<string, JsonValue>>;

export type EntityPresentationComponentProps<Data> = {
	readonly data: Data;
	readonly viewContext: JsonValue;
	readonly reference: EntityReference;
};

export type EntityPresentationDefinition = {
	readonly prepare: EntityPresentationPrepare;
	readonly entity?: EntityPresentationDefinition;
	readonly component: ComponentType<EntityPresentationComponentProps<unknown>>;
};

export type EntityReference = EntitySyncState & {
	readonly entityId: string;
	readonly name: null | string;
	readonly entitySchemaSlug: string;
	readonly restriction?: null | Message;
	readonly ownerPluginId: null | string;
};

export type EntityPresentationPrepare<Data = unknown> = (context: {
	readonly formatters: Formatters;
	readonly references: readonly EntityReference[];
	readonly sources: ReadonlyMap<string, EntityPresentationSource>;
	readonly context?: undefined | EntityPresentationPayload["context"];
}) => Result.Result<Readonly<Record<string, Data>>, unknown>;

export const isEntityPresentationDefinition = (
	value: unknown,
): value is EntityPresentationDefinition =>
	typeof value === "object" &&
	value !== null &&
	"prepare" in value &&
	typeof value.prepare === "function" &&
	"component" in value &&
	isComponentType(value.component) &&
	(!("entity" in value) ||
		value.entity === undefined ||
		isEntityPresentationDefinition(value.entity));

export const defineEntityPresentation = <Data,>(definition: {
	readonly entity?: EntityPresentationDefinition;
	readonly prepare: EntityPresentationPrepare<Data>;
	readonly component: ComponentType<EntityPresentationComponentProps<Data>>;
}): EntityPresentationDefinition => {
	// This is the existential boundary: callers are checked with Data, then registries erase it.
	// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
	return definition as unknown as EntityPresentationDefinition;
};

export type EntityPresentationRegistration = {
	readonly ownerPluginId: string;
	readonly entitySchemaSlug: string;
	readonly layout: EntityResultsLayout;
	readonly load: () => Promise<EntityPresentationDefinition>;
};

type PresentationRuntime = { readonly definition: EntityPresentationDefinition };
type PreparedPresentation =
	{ readonly success: false } | { readonly success: true; readonly data: unknown };
type PresentationSlot =
	| { readonly status: "idle" | "failed" | "loading" }
	| {
			readonly status: "ready";
			readonly owner: PresentationRuntime;
			readonly entity: PresentationRuntime;
	  };
type PresentationRegistry = {
	readonly load: (key: string) => void;
	readonly subscribe: (listener: () => void) => () => void;
	readonly getSnapshot: () => ReadonlyMap<string, PresentationSlot>;
};

class PresentationLoadError extends Schema.TaggedError<
	PresentationLoadError,
	{ readonly brand: unique symbol }
>()("PresentationLoadError", { cause: Schema.Unknown }) {}

const registryKey = (
	ownerPluginId: string,
	entitySchemaSlug: string,
	layout: EntityResultsLayout,
) => `${ownerPluginId}\u0000${entitySchemaSlug}\u0000${layout}`;

const PresentationRegistryContext = createContext<null | PresentationRegistry>(null);

const createPresentationRegistry = (
	registrations: readonly EntityPresentationRegistration[],
): PresentationRegistry => {
	const loaders = new Map(
		registrations.map((registration) => [
			registryKey(registration.ownerPluginId, registration.entitySchemaSlug, registration.layout),
			registration.load,
		]),
	);
	const listeners = createListeners();
	let snapshot: ReadonlyMap<string, PresentationSlot> = new Map(
		[...loaders.keys()].map((key) => [key, { status: "idle" }]),
	);
	const update = (key: string, slot: PresentationSlot) => {
		snapshot = new Map(snapshot).set(key, slot);
		listeners.notify();
	};
	return {
		getSnapshot: () => snapshot,
		subscribe: listeners.subscribe,
		load: (key) => {
			const loadDefinition = loaders.get(key);
			if (loadDefinition === undefined || snapshot.get(key)?.status !== "idle") {
				return;
			}
			update(key, { status: "loading" });
			void Effect.runFork(
				Effect.tryPromise({
					try: loadDefinition,
					catch: (cause) => new PresentationLoadError({ cause }),
				}).pipe(
					Effect.flatMap((definition) =>
						Effect.sync(() => {
							update(key, {
								status: "ready",
								owner: { definition },
								entity: { definition: definition.entity ?? definition },
							});
						}),
					),
					Effect.catch(() =>
						Effect.sync(() => {
							update(key, { status: "failed" });
						}),
					),
				),
			);
		},
	};
};

const usePresentationRegistry = () => {
	const registry = useContext(PresentationRegistryContext);
	if (!registry) {
		throw new Error("EntityResults must be used in a bootstrapped client application");
	}
	return registry;
};

export const EntityPresentationRegistryProvider = ({
	children,
	registrations,
}: {
	readonly children: ReactNode;
	readonly registrations: readonly EntityPresentationRegistration[];
}) => {
	const registry = useMemo(() => createPresentationRegistry(registrations), [registrations]);
	return (
		<PresentationRegistryContext.Provider value={registry}>
			{children}
		</PresentationRegistryContext.Provider>
	);
};

const untitled = kernelMessage("sdk.entity-results.untitled");

const referenceTitle = (t: ReturnType<typeof useT>, reference: EntityReference) => {
	if (reference.restriction) {
		return t(reference.restriction);
	}
	return reference.name ?? t(untitled);
};

const BasicEntityLink = ({ reference }: { readonly reference: EntityReference }) => {
	const t = useT();
	return (
		<PluginLink to={{ kind: "entity", entityId: reference.entityId }}>
			{referenceTitle(t, reference)}
		</PluginLink>
	);
};

export const EntityCard = ({
	art,
	title,
	layout,
	detail,
	typeName,
	reference,
}: {
	readonly title: string;
	/** Shown in place of the title's initial. */
	readonly art?: ReactNode;
	readonly detail?: ReactNode;
	readonly typeName?: ReactNode;
	readonly reference: EntityReference;
	readonly layout: EntityResultsLayout;
}) => {
	const t = useT();
	return (
		<article
			data-layout={layout}
			data-entity-id={reference.entityId}
			className={
				layout === "grid" ? `${resultCardClass} gap-2` : "flex min-w-0 items-center gap-3.5"
			}
		>
			<PluginLink
				to={{ kind: "entity", entityId: reference.entityId }}
				className={layout === "grid" ? "block min-w-0" : "block shrink-0"}
				aria-label={t(kernelMessage("sdk.entity-results.open-item", { name: title }))}
			>
				{art ?? (
					<EntityArtWell
						url={undefined}
						monogram={title}
						state={fieldSyncState(null, reference)}
						className={entityArtworkClassName(layout)}
					/>
				)}
			</PluginLink>
			<div className="grid min-w-0 flex-1 gap-1">
				<span className="flex min-w-0 items-baseline gap-1.5">
					<PluginLink className="min-w-0" to={{ kind: "entity", entityId: reference.entityId }}>
						<span className="line-clamp-2 min-w-0 text-body font-semibold text-text">{title}</span>
					</PluginLink>
					{isTitleProvisional(reference) && <SyncPip reason="translating" />}
				</span>
				{typeName === undefined ? null : (
					<span className="truncate text-label text-text-muted">{typeName}</span>
				)}
				{detail}
			</div>
		</article>
	);
};

const GenericEntityCard = ({
	layout,
	reference,
}: {
	readonly reference: EntityReference;
	readonly layout: EntityResultsLayout;
}) => {
	const t = useT();
	const schemaName = useEntitySchemaName();
	return (
		<EntityCard
			layout={layout}
			reference={reference}
			typeName={schemaName(reference)}
			title={referenceTitle(t, reference)}
		/>
	);
};

const ItemFailure = ({
	message,
	onRetry,
	reference,
}: {
	readonly message: Message;
	readonly onRetry?: () => void;
	readonly reference: EntityReference;
}) => {
	const t = useT();
	return (
		<article>
			<StatusMessage tone="error">{t(message)}</StatusMessage>
			<BasicEntityLink reference={reference} />
			{onRetry && (
				<Button type="button" variant="ghost" onClick={onRetry}>
					{t(kernelMessage("common.action.try-again"))}
				</Button>
			)}
		</article>
	);
};

class PresentationErrorBoundary extends Component<
	{
		readonly children: ReactNode;
		readonly onRetry: () => void;
		readonly reference: EntityReference;
	},
	{ readonly failed: boolean }
> {
	override state = { failed: false };

	static getDerivedStateFromError() {
		return { failed: true };
	}

	override render() {
		if (this.state.failed) {
			return (
				<ItemFailure
					reference={this.props.reference}
					message={kernelMessage("sdk.presentation.display-failed")}
					onRetry={() => {
						this.setState({ failed: false });
						this.props.onRetry();
					}}
				/>
			);
		}
		return this.props.children;
	}
}

const PresentedEntity = ({
	data,
	reference,
	definition,
	viewContext,
}: {
	readonly data: unknown;
	readonly viewContext: JsonValue;
	readonly reference: EntityReference;
	readonly definition: EntityPresentationDefinition;
}) => {
	const [attempt, setAttempt] = useState(0);
	const Presentation = definition.component;
	return (
		<PresentationErrorBoundary
			key={attempt}
			reference={reference}
			onRetry={() => setAttempt((value) => value + 1)}
		>
			<Presentation data={data} reference={reference} viewContext={viewContext} />
		</PresentationErrorBoundary>
	);
};

type ResolvedItem =
	| { readonly kind: "failed"; readonly reference: EntityReference }
	| { readonly kind: "generic"; readonly reference: EntityReference }
	| {
			readonly kind: "pending";
			readonly failed: boolean;
			readonly presentationKey: string;
			readonly reference: EntityReference;
	  }
	| {
			readonly kind: "ready";
			readonly data: unknown;
			readonly reference: EntityReference;
			readonly definition: EntityPresentationDefinition;
	  };

const EntityResultItem = ({
	item,
	layout,
	viewContext,
}: {
	readonly item: ResolvedItem;
	readonly viewContext: JsonValue;
	readonly layout: EntityResultsLayout;
}) => {
	if (item.kind === "pending") {
		return (
			<PendingPresentation
				layout={layout}
				failed={item.failed}
				reference={item.reference}
				presentationKey={item.presentationKey}
			/>
		);
	}
	let content: ReactNode;
	if (item.kind === "generic") {
		content = <GenericEntityCard layout={layout} reference={item.reference} />;
	} else if (item.kind === "failed") {
		content = (
			<ItemFailure
				reference={item.reference}
				message={kernelMessage("sdk.presentation.load-failed")}
			/>
		);
	} else {
		content = (
			<PresentedEntity
				data={item.data}
				viewContext={viewContext}
				reference={item.reference}
				definition={item.definition}
			/>
		);
	}
	return (
		<div className={`animate-appear ${layout === "grid" ? resultFrameClass : "min-w-0"}`}>
			{content}
		</div>
	);
};

const ObservedEntity = ({
	children,
	entityId,
	register,
	className,
}: {
	readonly entityId: string;
	readonly className: string;
	readonly children: ReactNode;
	readonly register: (entityId: string, element: HTMLDivElement) => () => void;
}) => {
	const ref = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const element = ref.current;
		return element ? register(entityId, element) : undefined;
	}, [entityId, register]);
	return (
		<div ref={ref} className={className}>
			{children}
		</div>
	);
};

const PendingPresentation = ({
	failed,
	layout,
	reference,
	presentationKey,
}: {
	readonly failed: boolean;
	readonly presentationKey: string;
	readonly reference: EntityReference;
	readonly layout: EntityResultsLayout;
}) => {
	const t = useT();
	const registry = usePresentationRegistry();
	useEffect(() => registry.load(presentationKey), [registry, presentationKey]);
	return failed ? (
		<ItemFailure reference={reference} message={kernelMessage("sdk.presentation.unavailable")} />
	) : (
		<article
			aria-busy
			data-layout={layout}
			className={layout === "grid" ? resultFrameClass : "min-w-0"}
			aria-label={t(
				reference.name === null
					? kernelMessage("common.status.loading")
					: kernelMessage("sdk.presentation.loading-named", { name: reference.name }),
			)}
		>
			<ResultSkeleton layout={layout} />
		</article>
	);
};

const CaptionedItem = (props: {
	readonly caption: ReactNode;
	readonly captioned: boolean;
	readonly children: ReactNode;
	readonly layout: EntityResultsLayout;
}) => {
	if (!props.captioned) {
		return props.children;
	}
	return props.layout === "grid" ? (
		<div className={captionedFrameClass}>
			{props.children}
			<div className="min-w-0">{props.caption}</div>
		</div>
	) : (
		<div className="flex min-w-0 items-center gap-3 *:first:flex-1">
			{props.children}
			<div className="max-w-2/5 min-w-0 shrink-0">{props.caption}</div>
		</div>
	);
};

export const EntityResults = ({
	layout,
	captions,
	selection,
	references,
	viewContext,
	presentations,
	renderItemActions,
	navigationEnabled = true,
}: {
	readonly viewContext: JsonValue;
	readonly navigationEnabled?: boolean;
	readonly layout: EntityResultsLayout;
	readonly selection?: undefined | ItemSelection;
	readonly references: readonly EntityReference[];
	/** A line under an item, by entity ID, such as the value a list is sorted by. */
	readonly captions?: undefined | ReadonlyMap<string, ReactNode>;
	readonly presentations: ReadonlyMap<string, EntityPresentationPayload>;
	readonly renderItemActions?: undefined | ((reference: EntityReference) => ReactNode);
}) => {
	const t = useT();
	const registry = usePresentationRegistry();
	const slots = useSyncExternalStore(
		registry.subscribe,
		registry.getSnapshot,
		registry.getSnapshot,
	);
	const { isActive, scrollRootRef } = usePluginScreenSurface();
	const requestPageRefresh = usePageRefreshRequest();
	const [visibleEntityIds, setVisibleEntityIds] = useState<ReadonlySet<string>>(() => new Set());
	const observer = useRef<null | IntersectionObserver>(null);
	const observedElements = useRef(new Map<Element, string>());
	const visibleElements = useRef(new Set<Element>());
	const visibleElementCounts = useRef(new Map<string, number>());
	const setElementVisibility = useCallback((element: Element, visible: boolean) => {
		const entityId = observedElements.current.get(element);
		if (entityId === undefined || visibleElements.current.has(element) === visible) {
			return;
		}
		const currentCount = visibleElementCounts.current.get(entityId) ?? 0;
		const nextCount = visible ? currentCount + 1 : currentCount - 1;
		if (visible) {
			visibleElements.current.add(element);
		} else {
			visibleElements.current.delete(element);
		}
		if (nextCount > 0) {
			visibleElementCounts.current.set(entityId, nextCount);
		} else {
			visibleElementCounts.current.delete(entityId);
		}
		if ((currentCount === 0) !== (nextCount === 0)) {
			setVisibleEntityIds((current) => {
				const next = new Set(current);
				if (nextCount > 0) {
					next.add(entityId);
				} else {
					next.delete(entityId);
				}
				return next;
			});
		}
	}, []);
	const clearVisibility = useCallback(() => {
		visibleElements.current.clear();
		visibleElementCounts.current.clear();
		setVisibleEntityIds((current) => (current.size === 0 ? current : new Set()));
	}, []);
	const register = useCallback(
		(entityId: string, element: HTMLDivElement) => {
			observedElements.current.set(element, entityId);
			observer.current?.observe(element);
			return () => {
				setElementVisibility(element, false);
				observedElements.current.delete(element);
				observer.current?.unobserve(element);
			};
		},
		[setElementVisibility],
	);
	useEffect(() => {
		if (!isActive || typeof IntersectionObserver === "undefined") {
			return undefined;
		}
		const nextObserver = new IntersectionObserver(
			(entries) => {
				for (const entry of entries) {
					setElementVisibility(entry.target, entry.isIntersecting);
				}
			},
			{ root: scrollRootRef.current },
		);
		observer.current = nextObserver;
		for (const element of observedElements.current.keys()) {
			nextObserver.observe(element);
		}
		return () => {
			observer.current = null;
			nextObserver.disconnect();
			clearVisibility();
		};
	}, [clearVisibility, isActive, scrollRootRef, setElementVisibility]);
	const interest = useMemo(
		() => ({ foreground: [], visible: [...visibleEntityIds].sort() }),
		[visibleEntityIds],
	);
	const refreshIdentity = JSON.stringify([layout, references.map(({ entityId }) => entityId)]);
	const { settled } = useEntityRefresh({
		interest,
		blocked: false,
		identity: refreshIdentity,
		onRefresh: () => Effect.sync(requestPageRefresh),
	});
	const formatters = useFormatters();
	const items = useMemo(() => {
		const grouped = new Map<PresentationRuntime, EntityReference[]>();
		const entries = references.map((reference) => {
			const presentationKey =
				reference.ownerPluginId === null
					? undefined
					: registryKey(reference.ownerPluginId, reference.entitySchemaSlug, layout);
			const slot = presentationKey === undefined ? undefined : slots.get(presentationKey);
			const runtime =
				slot?.status === "ready"
					? slot[presentations.get(reference.entityId)?.scope ?? "owner"]
					: undefined;
			if (runtime) {
				const group = grouped.get(runtime) ?? [];
				group.push(reference);
				grouped.set(runtime, group);
			}
			return { slot, runtime, presentationKey };
		});
		const prepared = new Map<PresentationRuntime, Map<string, PreparedPresentation>>();
		for (const [runtime, group] of grouped) {
			const runtimeData = new Map<string, PreparedPresentation>();
			prepared.set(runtime, runtimeData);
			const contexts = new Map<string, EntityReference[]>();
			for (const reference of group) {
				const key = JSON.stringify(presentations.get(reference.entityId)?.context ?? null);
				const contextGroup = contexts.get(key) ?? [];
				contextGroup.push(reference);
				contexts.set(key, contextGroup);
			}
			for (const contextGroup of contexts.values()) {
				const unique = [
					...new Map(contextGroup.map((reference) => [reference.entityId, reference])).values(),
				];
				unique.sort((left, right) => compareCodeUnits(left.entityId, right.entityId));
				for (let offset = 0; offset < unique.length; offset += 100) {
					const batchReferences = unique.slice(offset, offset + 100);
					const sources = new Map<string, EntityPresentationSource>();
					for (const reference of batchReferences) {
						const source = presentations.get(reference.entityId);
						if (
							source !== undefined &&
							source.pluginId === reference.ownerPluginId &&
							source.schemaSlug === reference.entitySchemaSlug
						) {
							sources.set(reference.entityId, source.data);
						}
					}
					let result: undefined | Result.Result<Readonly<Record<string, unknown>>, unknown>;
					if (sources.size === batchReferences.length) {
						try {
							result = runtime.definition.prepare({
								sources,
								formatters,
								references: batchReferences,
								context: presentations.get(batchReferences[0]?.entityId ?? "")?.context,
							});
						} catch {
							for (const reference of batchReferences) {
								runtimeData.set(reference.entityId, { success: false });
							}
							continue;
						}
					}
					if (result === undefined || Result.isFailure(result)) {
						for (const reference of batchReferences) {
							runtimeData.set(reference.entityId, { success: false });
						}
						continue;
					}
					const requested = new Set(batchReferences.map(({ entityId }) => entityId));
					const hasUnexpected = Object.keys(result.success).some(
						(entityId) => !requested.has(entityId),
					);
					for (const reference of batchReferences) {
						const data = result.success[reference.entityId];
						runtimeData.set(
							reference.entityId,
							hasUnexpected || data === undefined ? { success: false } : { data, success: true },
						);
					}
				}
			}
		}

		return references.map<ResolvedItem>((reference, index) => {
			const { slot, runtime, presentationKey } = entries[index] ?? {};
			if (!runtime) {
				if (slot && presentationKey !== undefined) {
					return { reference, kind: "pending", presentationKey, failed: slot.status === "failed" };
				}
				return { reference, kind: "generic" };
			}
			const preparedPresentation = prepared.get(runtime)?.get(reference.entityId);
			if (preparedPresentation?.success !== true) {
				return { reference, kind: "failed" };
			}
			return {
				reference,
				kind: "ready",
				definition: runtime.definition,
				data: preparedPresentation.data,
			};
		});
	}, [layout, presentations, references, slots, formatters]);
	const frameClass = layout === "grid" ? resultFrameClass : "min-w-0";
	return (
		<NavigationEnabledContext.Provider value={navigationEnabled}>
			<div className="@container">
				<div className={resultsLayoutClasses[layout]}>
					{items.map((item) => (
						<CaptionedItem
							layout={layout}
							key={item.reference.entityId}
							caption={captions?.get(item.reference.entityId)}
							captioned={captions !== undefined && captions.size > 0}
						>
							<SettleHighlight
								className={`rounded-lg ${frameClass}`}
								reason={settled.get(item.reference.entityId)}
							>
								<ObservedEntity
									register={register}
									className={frameClass}
									entityId={item.reference.entityId}
								>
									<SelectableItem
										selection={selection}
										className={frameClass}
										id={item.reference.entityId}
										label={
											item.reference.name === null
												? t(untitled)
												: formatDisplayText(t, item.reference.name)
										}
									>
										{renderItemActions === undefined || selection !== undefined ? (
											<EntityResultItem item={item} layout={layout} viewContext={viewContext} />
										) : (
											<div
												className={
													layout === "grid"
														? `relative ${frameClass}`
														: "flex min-w-0 items-center gap-2"
												}
											>
												<div className={`flex-1 ${frameClass}`}>
													<EntityResultItem item={item} layout={layout} viewContext={viewContext} />
												</div>
												<div
													className={
														layout === "grid"
															? "absolute top-2 right-2 rounded-sm bg-raised/90 shadow-small backdrop-blur-sm"
															: undefined
													}
												>
													{renderItemActions(item.reference)}
												</div>
											</div>
										)}
									</SelectableItem>
								</ObservedEntity>
							</SettleHighlight>
						</CaptionedItem>
					))}
				</div>
			</div>
		</NavigationEnabledContext.Provider>
	);
};
