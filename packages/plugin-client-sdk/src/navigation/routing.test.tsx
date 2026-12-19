import { afterEach, describe, expect } from "bun:test";

import {
	EntityId,
	EntitySchemaSlug,
	PluginId,
	PluginPackageId,
} from "@ryot-io/contract/schema/brands";
import type { DisplayText } from "@ryot-io/i18n/message";
import { testText } from "@ryot-io/kernel-messages/testing";
import {
	type EntityWatch,
	type PluginBridgeNavigate,
	PluginEntityLocation,
	type PluginLeadingIntent,
	type PluginLogicalLocation,
	type PluginRouteLocation,
} from "@ryot-io/plugin-client-contract";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { waitFor } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Match } from "effect";
import { act, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";

import type { EntityUpdate, RyotClientAdapter } from "../client/adapter";
import type { RyotNavigationTarget } from "../client/navigation-target";
import { PluginScreenFrame } from "../plugin-screen";
import { RyotProvider, useRyot } from "../queries/provider";
import { useEntityRefresh } from "../refresh/entity-hooks";
import { createTestRyotClock, TestI18nProvider, waitForMessagePortMacrotask } from "../testing";
import {
	createPluginRouteResolver,
	type EntityRendererProps,
	PluginLink,
	PluginRouter,
	type PluginRouterDefinition,
	usePluginLocation,
	usePluginParams,
	usePluginSearch,
} from "./routing";
import { createPluginNavigationStore, type PluginRouterNavigation } from "./store";

let mountCount = 0;
let entityMountCount = 0;
const packageId = "test/fixture";

const ItemRoute = () => {
	const { itemId } = usePluginParams();
	return <p>Item {itemId}</p>;
};

const NewItemRoute = () => <p>New item</p>;

const NotFound = () => <p>Fixture page not found.</p>;

const Draft = () => {
	const [open, setOpen] = useState(false);
	return (
		<div>
			{open ? <p>Details open</p> : null}
			<button type="button" onClick={() => setOpen(true)}>
				Open details
			</button>
		</div>
	);
};

const FramedHome = () => <PluginScreenFrame title={testText("Home")}>Content</PluginScreenFrame>;

const EntityRenderer = ({ entityId, entitySchemaSlug }: EntityRendererProps) => {
	const [count, setCount] = useState(0);
	useState(() => {
		entityMountCount += 1;
	});

	return (
		<div>
			<p>{`${entityId}:${entitySchemaSlug}:${count}`}</p>
			<button type="button" onClick={() => setCount((value) => value + 1)}>
				Increment entity
			</button>
		</div>
	);
};

const Home = () => {
	const [greetings, setGreetings] = useState(0);
	const { navigation } = useRyot();
	const tab = usePluginSearch().get("tab");

	useState(() => {
		mountCount += 1;
	});

	return (
		<div>
			<p>Greeted {greetings} times.</p>
			<p>Tab {tab ?? "none"}</p>
			<button type="button" onClick={() => setGreetings((count) => count + 1)}>
				Greet
			</button>
			<PluginLink
				to={{ packageId, kind: "plugin-route", path: "/items/item-1", search: { tab: "stats" } }}
			>
				Item 1
			</PluginLink>
			<button
				type="button"
				onClick={() => navigation.push({ packageId, kind: "plugin-route", path: "/items/item-2" })}
			>
				Push item 2
			</button>
			<button
				type="button"
				onClick={() => navigation.replace({ packageId, path: "/", kind: "plugin-route" })}
			>
				Replace home
			</button>
		</div>
	);
};

let roots: Root[] = [];
let clocks: Array<ReturnType<typeof createTestRyotClock>> = [];

const makeClock = (
	overrides: Partial<RyotClientAdapter> = {},
	navigation?: PluginRouterNavigation,
) => {
	const clock = createTestRyotClock(overrides, navigation);
	clocks.push(clock);
	return clock;
};

const DRAG_START = 1_000;
const DRAG_END = 1_400;

const pointer = (type: string, clientX: number, timeStamp: number) => {
	const event = new PointerEvent(type, { clientX, clientY: 0, pointerId: 1, bubbles: true });
	Object.defineProperty(event, "timeStamp", { value: timeStamp, configurable: true });
	return event;
};

const routeLocation = (path: string, search = ""): PluginRouteLocation => ({
	path,
	search,
	kind: "route",
});
const entityLocation = (entityId: string, entitySchemaSlug: string, search = "") =>
	PluginEntityLocation.make({
		search,
		kind: "entity",
		entityId: EntityId.make(entityId),
		entitySchemaSlug: EntitySchemaSlug.make(entitySchemaSlug),
	});

let observedSearch: undefined | URLSearchParams;
let observedParams: undefined | Record<string, string>;
let observedLocation: undefined | PluginLogicalLocation;

const LocationProbe = () => {
	const params = usePluginParams();
	const search = usePluginSearch();
	const location = usePluginLocation();
	useEffect(() => {
		observedLocation = location;
		observedParams = params;
		observedSearch = search;
	});
	return <p>{`${location.kind}:${search.toString()}`}</p>;
};

const openChannel = (
	definition: PluginRouterDefinition = { home: { component: Home } },
	resolve = createPluginRouteResolver(definition),
	adapter: Partial<RyotClientAdapter> = {},
) => {
	const messages: unknown[] = [];
	const heights: number[] = [];
	const store = createPluginNavigationStore(resolve);
	const navigation: PluginRouterNavigation = {
		views: store.views,
		subscribe: store.subscribe,
		getSnapshot: store.getSnapshot,
		registerShortcut: () => () => undefined,
		completeTransition: store.completeTransition,
		back: () => messages.push({ type: "navigate-back" }),
		openDrawer: () => messages.push({ type: "open-drawer" }),
		publishContentHeight: (height: number) => heights.push(height),
		publishTitle: (title: null | DisplayText) => messages.push({ title, type: "header" }),
	};
	let compact = false;
	let edgeBack = false;
	let leading: PluginLeadingIntent = "none";
	let position = -1;
	const send = (
		path: string,
		search = "",
		options: { readonly key?: string; readonly index?: number } = {},
	) => {
		position = options.index ?? position + 1;
		store.setLocation({
			compact,
			leading,
			edgeBack,
			entry: {
				index: position,
				key: options.key ?? `k${position}`,
				location: routeLocation(path, search),
			},
		});
	};
	const sendEntity = (
		entityId: string,
		entitySchemaSlug: string,
		options: { readonly key?: string; readonly index?: number; readonly search?: string } = {},
	) => {
		position = options.index ?? position + 1;
		const location = entityLocation(entityId, entitySchemaSlug, options.search);
		store.setLocation({
			compact,
			leading,
			edgeBack,
			entry: { location, index: position, key: options.key ?? `k${position}` },
		});
	};
	const navigate = (mode: "push" | "replace", to: RyotNavigationTarget) => {
		const target: PluginBridgeNavigate["target"] = Match.value(to).pipe(
			Match.when({ kind: "plugin-preferences" }, ({ packageId: targetPackage }) => ({
				kind: "plugin-preferences" as const,
				packageId: PluginPackageId.make(targetPackage),
			})),
			Match.when({ kind: "plugin-route" }, ({ path, search, packageId: targetPackage }) => ({
				path,
				kind: "plugin-route" as const,
				packageId: PluginPackageId.make(targetPackage),
				search: search === undefined ? "" : new URLSearchParams(search).toString(),
			})),
			Match.when({ kind: "entity" }, ({ entityId }) => ({
				kind: "entity" as const,
				entityId: EntityId.make(entityId),
			})),
			Match.when({ kind: "saved-view" }, ({ reference }) => ({
				kind: "saved-view" as const,
				reference: Match.value(reference).pipe(
					Match.when({ kind: "kernel" }, ({ slug }) => ({ slug, kind: "kernel" as const })),
					Match.when({ kind: "plugin" }, ({ slug, pluginId }) => ({
						slug,
						kind: "plugin" as const,
						pluginId: PluginId.make(pluginId),
					})),
					Match.exhaustive,
				),
			})),
			Match.when({ kind: "share" }, (share) => ({
				...share,
				entityId: EntityId.make(share.entityId),
			})),
			Match.when({ kind: "kernel-page" }, ({ page }) => ({ page, kind: "kernel-page" as const })),
			Match.exhaustive,
		);
		messages.push({ mode, target, type: "navigate" });
	};

	return {
		send,
		store,
		heights,
		messages,
		sendEntity,
		navigation,
		clock: makeClock({ navigate, ...adapter }, navigation),
		setEdge: (edge: {
			readonly compact: boolean;
			readonly edgeBack: boolean;
			readonly leading?: PluginLeadingIntent;
		}) => {
			compact = edge.compact;
			edgeBack = edge.edgeBack;
			leading = edge.leading ?? leading;
			const { entry } = store.getSnapshot();
			if (entry !== undefined) {
				store.setLocation({ entry, compact, leading, edgeBack });
			}
		},
	};
};

const activeScreen = (container: HTMLElement) => {
	const element = [...container.querySelectorAll<HTMLElement>('[tabindex="-1"]')].find(
		(candidate) => !candidate.hasAttribute("aria-hidden"),
	);
	if (element === undefined) {
		throw new Error("expected an active screen");
	}
	return element;
};

const activeScrollRoot = (container: HTMLElement) => {
	const element = activeScreen(container).querySelector<HTMLElement>("[data-scroll-root]");
	if (element === null) {
		throw new Error("expected an active scroll root");
	}
	return element;
};

const requireButton = (container: HTMLElement, name: string) => {
	const button = [...container.querySelectorAll("button")].find(
		(candidate) => candidate.textContent === name,
	);
	if (button === undefined) {
		throw new Error(`expected a ${name} button`);
	}
	return button;
};

const renderRouter = (channel: ReturnType<typeof openChannel>) => {
	const container = document.createElement("div");
	document.body.append(container);
	const root = createRoot(container);
	roots.push(root);

	act(() => {
		root.render(
			<TestI18nProvider>
				<RyotProvider runtime={channel.clock.runtime}>
					<PluginRouter />
				</RyotProvider>
			</TestI18nProvider>,
		);
	});

	return container;
};

const mount = (
	routes: Array<{ path: string; component: typeof ItemRoute }> = [],
	notFound?: typeof NotFound,
) => {
	const definition = notFound
		? { routes, notFound, home: { component: Home } }
		: { routes, home: { component: Home } };
	const channel = openChannel(definition);
	const container = renderRouter(channel);
	return {
		container,
		store: channel.store,
		heights: channel.heights,
		messages: channel.messages,
		setEdge: (edge: {
			readonly compact: boolean;
			readonly edgeBack: boolean;
			readonly leading?: PluginLeadingIntent;
		}) => act(() => channel.setEdge(edge)),
		sendLocation: (
			path: string,
			search = "",
			options: { readonly key?: string; readonly index?: number } = {},
		) => act(() => channel.send(path, search, options)),
		sendEntityLocation: (
			entityId: string,
			entitySchemaSlug: string,
			options: { readonly key?: string; readonly index?: number } = {},
		) => act(() => channel.sendEntity(entityId, entitySchemaSlug, options)),
	};
};

afterEach(() => {
	for (const root of roots) {
		act(() => root.unmount());
	}
	roots = [];
	const disposing = clocks;
	clocks = [];
	return Effect.runPromise(
		Effect.andThen(
			Effect.forEach(disposing, (clock) => Effect.promise(() => clock.dispose()), {
				discard: true,
				concurrency: "unbounded",
			}),
			Effect.sync(() => {
				mountCount = 0;
				entityMountCount = 0;
				observedParams = undefined;
				observedSearch = undefined;
				observedLocation = undefined;
			}),
		),
	);
});

describe("PluginRouter", () => {
	it.live(
		"opens explicit routes without treating an undeclared root as home",
		() =>
			Effect.gen(function* () {
				const channel = openChannel({
					notFound: NotFound,
					routes: [{ path: "/items/new", component: NewItemRoute }],
				});
				const container = renderRouter(channel);
				act(() => channel.send("/items/new"));
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("New item")),
				);
				act(() => channel.send("/"));
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("Fixture page not found.")),
				);
			}),
		testTimeout,
	);
	it.live(
		"reports the active screen's content height with its bottom padding",
		() =>
			Effect.gen(function* () {
				const { heights, sendLocation } = mount();
				sendLocation("/");
				yield* Effect.promise(() => waitFor(() => expect(heights.at(-1)).toBe(32)));
			}),
		testTimeout,
	);
	it.live(
		"withdraws retained-screen interest and waits for running refresh before pop catch-up",
		() =>
			Effect.gen(function* () {
				let hint!: (event: EntityUpdate) => void;
				let watches = 0;
				let disposals = 0;
				const watchEntities = (_interest: EntityWatch, listener: typeof hint) => {
					watches++;
					hint = listener;
					return {
						update: () => undefined,
						dispose: () => {
							disposals++;
						},
					};
				};
				const pending: Array<PromiseWithResolvers<void>> = [];
				const onRefresh = () => {
					const deferred = Promise.withResolvers<void>();
					pending.push(deferred);
					return Effect.promise(() => deferred.promise);
				};
				const InterestedHome = () => {
					useEntityRefresh({
						onRefresh,
						blocked: false,
						identity: "home",
						interest: { visible: [], foreground: ["root"] },
					});
					return <p>Interested home</p>;
				};
				const definition = {
					home: { component: InterestedHome },
					routes: [{ path: "/item", component: ItemRoute }],
				};
				const channel = openChannel(definition, createPluginRouteResolver(definition), {
					watchEntities,
				});
				const container = renderRouter(channel);
				act(() => channel.send("/", "", { index: 0, key: "home" }));
				expect(watches).toBe(1);
				act(() => hint({ entityId: "root", reason: "populated" }));
				yield* Effect.promise(() => channel.clock.advance(250));
				expect(pending).toHaveLength(1);
				act(() => channel.send("/item"));
				expect(disposals).toBe(1);
				expect(container.textContent).toContain("Interested home");
				act(() => channel.send("/", "", { index: 0, key: "home" }));
				expect(watches).toBe(2);
				yield* Effect.promise(() => channel.clock.advance(300));
				expect(pending).toHaveLength(1);
				yield* Effect.promise(() =>
					act(() => {
						pending[0]?.resolve();
						return Promise.resolve();
					}),
				);
				yield* Effect.promise(() => channel.clock.advance(250));
				expect(pending).toHaveLength(2);
			}),
		testTimeout,
	);

	it("renders nothing before the first location message", () => {
		const { container } = mount();
		expect(container.textContent).toBe("");
	});

	it.live(
		"renders a location that arrived before the router mounted",
		() =>
			Effect.gen(function* () {
				const channel = openChannel({
					home: { component: Home },
					routes: [{ component: ItemRoute, path: "/items/$itemId" }],
				});
				channel.send("/items/item-9");
				yield* Effect.promise(() =>
					waitFor(() => expect(channel.store.getSnapshot().entry).toBeDefined()),
				);

				const container = renderRouter(channel);

				expect(container.textContent).toContain("Item item-9");
			}),
		testTimeout,
	);

	it.live(
		"matches a route with a parameter, URL-decoding the segment",
		() =>
			Effect.gen(function* () {
				const { container, sendLocation } = mount([
					{ component: ItemRoute, path: "/items/$itemId" },
				]);
				sendLocation("/items/hello%20world");
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("Item hello world")),
				);
			}),
		testTimeout,
	);

	it.live(
		"matches a static route before an overlapping dynamic route",
		() =>
			Effect.gen(function* () {
				const channel = openChannel({
					home: { component: Home },
					routes: [
						{ component: ItemRoute, path: "/items/$itemId" },
						{ path: "/items/new", component: NewItemRoute },
					],
				});
				const container = renderRouter(channel);
				act(() => channel.send("/items/new"));
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("New item")),
				);
				expect(container.textContent).not.toContain("Item new");
			}),
		testTimeout,
	);

	it.live(
		"passes through a param segment that is not valid percent-encoding",
		() =>
			Effect.gen(function* () {
				const { container, sendLocation } = mount([
					{ component: ItemRoute, path: "/items/$itemId" },
				]);
				sendLocation("/items/%zz");
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("Item %zz")),
				);
			}),
		testTimeout,
	);

	it.live(
		"renders the default not-found state for an unmatched path",
		() =>
			Effect.gen(function* () {
				const { container, sendLocation } = mount([
					{ component: ItemRoute, path: "/items/$itemId" },
				]);
				sendLocation("/does-not-exist");
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("Page not found")),
				);
			}),
		testTimeout,
	);

	it.live(
		"renders a plugin not-found component for an unmatched path",
		() =>
			Effect.gen(function* () {
				const { container, sendLocation } = mount(
					[{ component: ItemRoute, path: "/items/$itemId" }],
					NotFound,
				);
				sendLocation("/does-not-exist");
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("Fixture page not found.")),
				);
			}),
		testTimeout,
	);

	it.live(
		"decodes search values through usePluginSearch",
		() =>
			Effect.gen(function* () {
				const { container, sendLocation } = mount();
				sendLocation("/", "tab=stats");
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("Tab stats")),
				);
			}),
		testTimeout,
	);

	it.live(
		"renders one stable unavailable component for unregistered entity locations",
		() =>
			Effect.gen(function* () {
				const { store, container, sendEntityLocation } = mount([
					{ component: ItemRoute, path: "/items/$itemId" },
				]);
				sendEntityLocation("entity-1", "fixture-sample");
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("This item can't be shown")),
				);
				const component = store.getSnapshot().screens[0]?.element.type;

				sendEntityLocation("entity-2", "fixture-sample", { index: 0, key: "k0" });
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("This item can't be shown")),
				);

				expect(store.getSnapshot().screens[0]?.element.type).toBe(component);
				expect(store.getSnapshot().screens[0]?.params).toEqual({});
			}),
		testTimeout,
	);

	it.live(
		"selects a registered entity renderer and passes its location props",
		() =>
			Effect.gen(function* () {
				const channel = openChannel({
					home: { component: Home },
					entities: { "fixture-sample": { component: EntityRenderer } },
				});
				const container = renderRouter(channel);

				act(() => channel.sendEntity("sample-1", "fixture-sample"));
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("sample-1:fixture-sample:0")),
				);

				expect(channel.store.getSnapshot().screens[0]?.element.type).toBe(EntityRenderer);
				expect(channel.store.getSnapshot().screens[0]?.params).toEqual({});
			}),
		testTimeout,
	);

	it.live(
		"uses the unavailable renderer for an unrelated entity schema",
		() =>
			Effect.gen(function* () {
				const channel = openChannel({
					home: { component: Home },
					entities: { "fixture-sample": { component: EntityRenderer } },
				});
				const container = renderRouter(channel);

				act(() => channel.sendEntity("task-1", "fixture-task"));
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("This item can't be shown")),
				);

				expect(channel.store.getSnapshot().screens[0]?.element.type).not.toBe(EntityRenderer);
			}),
		testTimeout,
	);

	it.live(
		"retains the registered renderer state across a pop without a wrapper remount",
		() =>
			Effect.gen(function* () {
				const channel = openChannel({
					home: { component: Home },
					entities: { "fixture-sample": { component: EntityRenderer } },
				});
				const container = renderRouter(channel);

				act(() => channel.sendEntity("sample-1", "fixture-sample", { index: 0, key: "sample-1" }));
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("sample-1:fixture-sample:0")),
				);
				const increment = container.querySelector("button");
				if (!increment) {
					throw new Error("expected an entity renderer button");
				}
				void act(() => increment.dispatchEvent(new MouseEvent("click", { bubbles: true })));
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("sample-1:fixture-sample:1")),
				);

				act(() => channel.sendEntity("sample-2", "fixture-sample", { index: 1, key: "sample-2" }));
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("sample-2:fixture-sample:0")),
				);
				expect(entityMountCount).toBe(2);

				act(() => channel.sendEntity("sample-1", "fixture-sample", { index: 0, key: "sample-1" }));
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("sample-1:fixture-sample:1")),
				);

				expect(entityMountCount).toBe(2);
				expect(channel.store.getSnapshot().screens.at(-1)?.element.type).toBe(EntityRenderer);
			}),
		testTimeout,
	);

	it.live(
		"exposes an entity location and its search through routing hooks",
		() =>
			Effect.gen(function* () {
				const channel = openChannel(undefined, () => ({ params: {}, element: <LocationProbe /> }));
				const container = renderRouter(channel);

				channel.sendEntity("entity-1", "fixture-sample", { search: "dialog=details" });
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toBe("entity:dialog=details")),
				);

				expect(observedLocation).toEqual<unknown>({
					kind: "entity",
					entityId: "entity-1",
					search: "dialog=details",
					entitySchemaSlug: "fixture-sample",
				});
				expect(observedParams).toEqual({});
				expect(observedSearch?.toString()).toBe("dialog=details");
			}),
		testTimeout,
	);

	it.live(
		"posts an exact PluginBridgeNavigate message on PluginLink click",
		() =>
			Effect.gen(function* () {
				const { messages, container, sendLocation } = mount();
				sendLocation("/");
				yield* Effect.promise(() =>
					waitFor(() => expect(container.querySelector("a")).not.toBeNull()),
				);

				const link = container.querySelector("a");
				if (!link) {
					throw new Error("expected a rendered plugin link");
				}
				expect(link.getAttribute("href")).toBe("/p/test/fixture/items/item-1?tab=stats");
				act(() => {
					link.dispatchEvent(
						new MouseEvent("click", { button: 0, bubbles: true, cancelable: true }),
					);
				});

				yield* Effect.promise(() =>
					waitFor(() =>
						expect(messages).toEqual([
							{
								mode: "push",
								type: "navigate",
								target: {
									search: "tab=stats",
									kind: "plugin-route",
									path: "/items/item-1",
									packageId: PluginPackageId.make(packageId),
								},
							} satisfies PluginBridgeNavigate,
						]),
					),
				);
			}),
		testTimeout,
	);

	it("derives an encoded entity href and dispatches an entity target", () => {
		const channel = openChannel();
		const container = document.createElement("div");
		document.body.append(container);
		const root = createRoot(container);
		roots.push(root);
		act(() => {
			root.render(
				<TestI18nProvider>
					<RyotProvider runtime={channel.clock.runtime}>
						<PluginLink to={{ kind: "entity", entityId: "entity/1" }}>Entity 1</PluginLink>
					</RyotProvider>
				</TestI18nProvider>,
			);
		});

		const link = container.querySelector("a");
		if (!link) {
			throw new Error("expected a rendered plugin link");
		}
		expect(link.getAttribute("href")).toBe("/e/entity%2F1");
		act(() => {
			link.dispatchEvent(new MouseEvent("click", { button: 0, bubbles: true, cancelable: true }));
		});

		expect(channel.messages).toEqual([
			{
				mode: "push",
				type: "navigate",
				target: { kind: "entity", entityId: EntityId.make("entity/1") },
			} satisfies PluginBridgeNavigate,
		]);
	});

	it("derives a kernel page href and dispatches a kernel page target", () => {
		const channel = openChannel();
		const container = document.createElement("div");
		document.body.append(container);
		const root = createRoot(container);
		roots.push(root);
		act(() => {
			root.render(
				<TestI18nProvider>
					<RyotProvider runtime={channel.clock.runtime}>
						<PluginLink to={{ kind: "kernel-page", page: "import-data" }}>Import</PluginLink>
					</RyotProvider>
				</TestI18nProvider>,
			);
		});

		const link = container.querySelector("a");
		if (!link) {
			throw new Error("expected a rendered plugin link");
		}
		expect(link.getAttribute("href")).toBe("/settings/import-data");
		act(() => {
			link.dispatchEvent(new MouseEvent("click", { button: 0, bubbles: true, cancelable: true }));
		});

		expect(channel.messages).toEqual([
			{
				mode: "push",
				type: "navigate",
				target: { kind: "kernel-page", page: "import-data" },
			} satisfies PluginBridgeNavigate,
		]);
	});

	it("dispatches plugin preferences without inventing an installation href", () => {
		const channel = openChannel();
		const container = document.createElement("div");
		document.body.append(container);
		const root = createRoot(container);
		roots.push(root);
		act(() => {
			root.render(
				<TestI18nProvider>
					<RyotProvider runtime={channel.clock.runtime}>
						<PluginLink to={{ packageId, kind: "plugin-preferences" }}>Preferences</PluginLink>
					</RyotProvider>
				</TestI18nProvider>,
			);
		});
		const link = container.querySelector("a");
		if (!link) {
			throw new Error("expected a rendered plugin link");
		}
		expect(link.getAttribute("href")).toBeNull();
		expect(link.getAttribute("role")).toBe("link");
		expect(link.tabIndex).toBe(0);
		act(() => {
			link.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
			);
		});
		expect(channel.messages).toEqual([
			{
				mode: "push",
				type: "navigate",
				target: { kind: "plugin-preferences", packageId: PluginPackageId.make(packageId) },
			} satisfies PluginBridgeNavigate,
		]);
	});

	it("composes click handlers and lets consumers cancel navigation", () => {
		const channel = openChannel();
		const container = document.createElement("div");
		document.body.append(container);
		const root = createRoot(container);
		roots.push(root);
		let clicks = 0;
		act(() => {
			root.render(
				<TestI18nProvider>
					<RyotProvider runtime={channel.clock.runtime}>
						<PluginLink
							to={{ packageId, kind: "plugin-route", path: "/items/item-1" }}
							onClick={(event) => {
								clicks += 1;
								event.preventDefault();
							}}
						>
							Item 1
						</PluginLink>
					</RyotProvider>
				</TestI18nProvider>,
			);
		});
		const link = container.querySelector("a");
		if (!link) {
			throw new Error("expected a rendered plugin link");
		}
		const event = new MouseEvent("click", { button: 0, bubbles: true, cancelable: true });
		void act(() => link.dispatchEvent(event));

		expect(clicks).toBe(1);
		expect(event.defaultPrevented).toBe(true);
		expect(channel.messages).toEqual([]);
	});

	it.live(
		"prevents native navigation on modifier and auxiliary clicks",
		() =>
			Effect.gen(function* () {
				const { messages, container, sendLocation } = mount();
				sendLocation("/");
				yield* Effect.promise(() =>
					waitFor(() => expect(container.querySelector("a")).not.toBeNull()),
				);

				const link = container.querySelector("a");
				if (!link) {
					throw new Error("expected a rendered plugin link");
				}
				const modified = new MouseEvent("click", {
					button: 0,
					bubbles: true,
					ctrlKey: true,
					cancelable: true,
				});
				const auxiliary = new MouseEvent("auxclick", {
					button: 1,
					bubbles: true,
					cancelable: true,
				});
				void act(() => link.dispatchEvent(modified));
				void act(() => link.dispatchEvent(auxiliary));

				yield* waitForMessagePortMacrotask;
				expect(modified.defaultPrevented).toBe(true);
				expect(auxiliary.defaultPrevented).toBe(true);
				expect(messages).toEqual([]);
			}),
		testTimeout,
	);

	it.live(
		"posts push and replace navigate messages from the client",
		() =>
			Effect.gen(function* () {
				const { messages, container, sendLocation } = mount();
				sendLocation("/");
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("Greeted 0 times.")),
				);

				const [, pushButton, replaceButton] = container.querySelectorAll("button");
				if (!pushButton || !replaceButton) {
					throw new Error("expected navigation buttons");
				}

				void act(() => pushButton.dispatchEvent(new MouseEvent("click", { bubbles: true })));
				void act(() => replaceButton.dispatchEvent(new MouseEvent("click", { bubbles: true })));

				yield* Effect.promise(() =>
					waitFor(() =>
						expect(messages).toEqual([
							{
								mode: "push",
								type: "navigate",
								target: {
									search: "",
									kind: "plugin-route",
									path: "/items/item-2",
									packageId: PluginPackageId.make(packageId),
								},
							} satisfies PluginBridgeNavigate,
							{
								mode: "replace",
								type: "navigate",
								target: {
									path: "/",
									search: "",
									kind: "plugin-route",
									packageId: PluginPackageId.make(packageId),
								},
							} satisfies PluginBridgeNavigate,
						]),
					),
				);
			}),
		testTimeout,
	);

	it.live(
		"preserves focus and state when the active entry key is unchanged",
		() =>
			Effect.gen(function* () {
				const { container, sendLocation } = mount();
				sendLocation("/");
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("Greeted 0 times.")),
				);
				expect(mountCount).toBe(1);

				const greetButton = container.querySelector("button");
				if (!greetButton) {
					throw new Error("expected a greet button");
				}
				void act(() => greetButton.dispatchEvent(new MouseEvent("click", { bubbles: true })));
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("Greeted 1 times.")),
				);
				greetButton.focus();

				sendLocation("/", "tab=stats", { index: 0, key: "k0" });
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("Tab stats")),
				);
				expect(container.textContent).toContain("Greeted 1 times.");
				expect(mountCount).toBe(1);
				expect(document.activeElement).toBe(greetButton);
			}),
		testTimeout,
	);

	it.live(
		"remounts the active screen for an ordinary same-index history replacement",
		() =>
			Effect.gen(function* () {
				const { container, sendLocation } = mount();
				sendLocation("/");
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("Greeted 0 times.")),
				);
				const greetButton = container.querySelector("button");
				if (!greetButton) {
					throw new Error("expected a greet button");
				}
				void act(() => greetButton.dispatchEvent(new MouseEvent("click", { bubbles: true })));
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("Greeted 1 times.")),
				);

				sendLocation("/", "tab=stats", { index: 0, key: "k0-replaced" });

				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("Greeted 0 times.")),
				);
				expect(mountCount).toBe(2);
			}),
		testTimeout,
	);

	it.live(
		"moves focus to the route container only when the active entry changes",
		() =>
			Effect.gen(function* () {
				const { container, sendLocation } = mount();
				sendLocation("/");
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("Greeted 0 times.")),
				);

				const routeContainer = container.querySelector('[tabindex="-1"]');
				const greetButton = container.querySelector("button");
				if (!greetButton || !(routeContainer instanceof HTMLElement)) {
					throw new Error("expected a route container and a greet button");
				}
				greetButton.focus();
				expect(document.hasFocus()).toBe(true);
				expect(document.activeElement).not.toBe(routeContainer);

				sendLocation("/", "tab=stats", { index: 1, key: "k1" });
				yield* Effect.promise(() =>
					waitFor(() => {
						const activeRouteContainer = [
							...container.querySelectorAll<HTMLElement>('[tabindex="-1"]'),
						].at(-1);
						expect(document.activeElement).toBe<unknown>(activeRouteContainer);
					}),
				);
			}),
		testTimeout,
	);

	it.live(
		"leaves focus alone when the first screen opens",
		() =>
			Effect.gen(function* () {
				const { container, sendLocation } = mount();
				sendLocation("/");
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("Greeted 0 times.")),
				);

				expect(document.activeElement).toBe(document.body);
			}),
		testTimeout,
	);

	it.live(
		"opens a replaced entry that resolves different content at the top with focus on it",
		() =>
			Effect.gen(function* () {
				const { container, sendLocation } = mount([
					{ component: ItemRoute, path: "/items/$itemId" },
				]);
				sendLocation("/", "", { index: 0, key: "k0" });
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("Greeted 0 times.")),
				);
				const previous = activeScrollRoot(container);
				previous.scrollTop = 400;
				requireButton(container, "Greet").focus();

				sendLocation("/items/item-1", "", { index: 0, key: "k0" });
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("Item item-1")),
				);

				expect(activeScrollRoot(container)).not.toBe(previous);
				expect(activeScrollRoot(container).scrollTop).toBe(0);
				expect(document.activeElement).toBe<unknown>(activeScreen(container));
			}),
		testTimeout,
	);

	it.live(
		"keeps a replaced route rendered by the same screen component mounted in place",
		() =>
			Effect.gen(function* () {
				const { container, sendLocation } = mount([
					{ component: Draft, path: "/drafts/new" },
					{ path: "/editor", component: Draft },
				]);
				sendLocation("/drafts/new", "", { index: 0, key: "k0" });
				const open = requireButton(container, "Open details");
				void act(() => open.dispatchEvent(new MouseEvent("click", { bubbles: true })));
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("Details open")),
				);
				const scrollRoot = activeScrollRoot(container);
				scrollRoot.scrollTop = 400;
				open.focus();

				sendLocation("/editor", "", { index: 0, key: "k0" });

				expect(container.textContent).toContain("Details open");
				expect(activeScrollRoot(container)).toBe(scrollRoot);
				expect(scrollRoot.scrollTop).toBe(400);
				expect(document.activeElement).toBe(open);
			}),
		testTimeout,
	);

	it.live(
		"keeps scroll and focus when the same screen changes its location in place",
		() =>
			Effect.gen(function* () {
				const { container, sendLocation } = mount();
				sendLocation("/", "", { index: 0, key: "k0" });
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("Greeted 0 times.")),
				);
				const scrollRoot = activeScrollRoot(container);
				scrollRoot.scrollTop = 400;
				const greet = requireButton(container, "Greet");
				greet.focus();

				sendLocation("/", "tab=stats", { index: 0, key: "k0" });
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("Tab stats")),
				);

				expect(activeScrollRoot(container)).toBe(scrollRoot);
				expect(scrollRoot.scrollTop).toBe(400);
				expect(document.activeElement).toBe(greet);
			}),
		testTimeout,
	);

	it.live(
		"restores the scroll and focus of the retained screen on back",
		() =>
			Effect.gen(function* () {
				const { container, sendLocation } = mount([
					{ component: ItemRoute, path: "/items/$itemId" },
				]);
				sendLocation("/", "", { index: 0, key: "k0" });
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("Greeted 0 times.")),
				);
				activeScrollRoot(container).scrollTop = 400;
				const greet = requireButton(container, "Greet");
				greet.focus();

				sendLocation("/items/item-1", "", { index: 1, key: "k1" });
				yield* Effect.promise(() =>
					waitFor(() => expect(document.activeElement).toBe<unknown>(activeScreen(container))),
				);
				expect(activeScrollRoot(container).scrollTop).toBe(0);

				sendLocation("/", "", { index: 0, key: "k0" });
				yield* Effect.promise(() => waitFor(() => expect(document.activeElement).toBe(greet)));
				expect(activeScrollRoot(container).scrollTop).toBe(400);
			}),
		testTimeout,
	);

	it.live(
		"restores a remembered scroll position after the document is replaced",
		() =>
			Effect.gen(function* () {
				const { store, container, sendLocation } = mount();
				sendLocation("/", "", { index: 0, key: "k0" });
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("Greeted 0 times.")),
				);
				const previous = activeScrollRoot(container);
				previous.scrollTop = 400;

				act(() => store.replaceDocument(createPluginRouteResolver({ home: { component: Home } })));
				sendLocation("/", "", { index: 0, key: "k0" });
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("Greeted 0 times.")),
				);

				expect(activeScrollRoot(container)).not.toBe(previous);
				expect(activeScrollRoot(container).scrollTop).toBe(400);
			}),
		testTimeout,
	);

	it.live(
		"retains the previous screen across a pop, without remounting it",
		() =>
			Effect.gen(function* () {
				const { container, sendLocation } = mount([
					{ component: ItemRoute, path: "/items/$itemId" },
				]);
				sendLocation("/");
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("Greeted 0 times.")),
				);
				expect(mountCount).toBe(1);

				sendLocation("/items/item-1");
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("Item item-1")),
				);

				sendLocation("/", "", { index: 0 });
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).not.toContain("Item item-1")),
				);

				expect(container.textContent).toContain("Greeted 0 times.");
				expect(mountCount).toBe(1);
			}),
		testTimeout,
	);

	it.live(
		"paints the retained screen instead of hiding it while a compact pop settles",
		() =>
			Effect.gen(function* () {
				const { setEdge, container, sendLocation } = mount([
					{ component: ItemRoute, path: "/items/$itemId" },
				]);
				setEdge({ compact: true, edgeBack: true });
				sendLocation("/");
				sendLocation("/items/item-1");
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("Item item-1")),
				);

				sendLocation("/", "", { index: 0 });
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).not.toContain("Item item-1")),
				);

				const screens = container.querySelectorAll<HTMLElement>('[tabindex="-1"]');
				expect(screens).toHaveLength(1);
				expect(screens[0]?.style.visibility).toBe("visible");
				expect(screens[0]?.style.transform).toBe("");
			}),
		testTimeout,
	);

	it.live(
		"swaps without retaining a leaving screen when the viewport is not compact",
		() =>
			Effect.gen(function* () {
				const { container, sendLocation } = mount([
					{ component: ItemRoute, path: "/items/$itemId" },
				]);
				sendLocation("/");
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("Greeted 0 times.")),
				);
				sendLocation("/items/item-1");
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("Item item-1")),
				);

				sendLocation("/", "", { index: 0 });
				yield* Effect.promise(() =>
					waitFor(() => expect(container.querySelectorAll('[tabindex="-1"]')).toHaveLength(1)),
				);

				expect(container.textContent).toContain("Greeted 0 times.");
				expect(mountCount).toBe(1);
			}),
		testTimeout,
	);

	it.live(
		"keeps a retained screen mounted and inert beneath the top screen",
		() =>
			Effect.gen(function* () {
				const { container, sendLocation } = mount([
					{ component: ItemRoute, path: "/items/$itemId" },
				]);
				sendLocation("/");
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("Greeted 0 times.")),
				);

				sendLocation("/items/item-1");
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("Item item-1")),
				);

				const screens = container.querySelectorAll('[tabindex="-1"]');
				expect(screens).toHaveLength(2);
				expect(screens[0]?.getAttribute("aria-hidden")).toBe("true");
				expect(screens[1]?.getAttribute("aria-hidden")).toBeNull();
			}),
		testTimeout,
	);

	it.live(
		"renders no back edge until the kernel hands the plugin the edge",
		() =>
			Effect.gen(function* () {
				const { container, sendLocation } = mount([
					{ component: ItemRoute, path: "/items/$itemId" },
				]);
				sendLocation("/");
				sendLocation("/items/item-1");
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("Item item-1")),
				);

				expect(container.querySelector('[data-plugin-edge="back"]')).toBeNull();
			}),
		testTimeout,
	);

	it.live(
		"keeps the visible leading intent independent from back-edge ownership",
		() =>
			Effect.gen(function* () {
				const channel = openChannel({ home: { component: FramedHome } });
				channel.setEdge({ compact: true, edgeBack: false, leading: "back" });
				const container = renderRouter(channel);
				act(() => channel.send("/"));

				yield* Effect.promise(() =>
					waitFor(() => expect(container.querySelector('[aria-label="Go back"]')).not.toBeNull()),
				);
				expect(container.querySelector('[aria-label="Open navigation"]')).toBeNull();
				expect(container.querySelector('[data-plugin-edge="back"]')).toBeNull();

				act(() => channel.setEdge({ compact: true, edgeBack: true, leading: "drawer" }));
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(container.querySelector('[aria-label="Open navigation"]')).not.toBeNull(),
					),
				);
				expect(container.querySelector('[aria-label="Go back"]')).toBeNull();
				expect(container.querySelector('[data-plugin-edge="back"]')).not.toBeNull();

				act(() => channel.setEdge({ compact: true, edgeBack: true, leading: "none" }));
				yield* Effect.promise(() =>
					waitFor(() => expect(container.querySelector("button")).toBeNull()),
				);
				expect(container.querySelector('[data-plugin-edge="back"]')).not.toBeNull();
			}),
		testTimeout,
	);

	it.live(
		"posts one navigate-back when an edge drag passes the commit threshold",
		() =>
			Effect.gen(function* () {
				const { setEdge, messages, container, sendLocation } = mount([
					{ component: ItemRoute, path: "/items/$itemId" },
				]);
				sendLocation("/");
				sendLocation("/items/item-1");
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("Item item-1")),
				);
				setEdge({ compact: true, edgeBack: true });

				const edge = container.querySelector('[data-plugin-edge="back"]');
				const root = container.firstElementChild;
				if (!(edge instanceof HTMLElement) || !(root instanceof HTMLElement)) {
					throw new Error("expected a plugin edge strip inside a router root");
				}
				Object.defineProperty(root, "clientWidth", { value: 300, configurable: true });

				act(() => {
					edge.dispatchEvent(pointer("pointerdown", 2, DRAG_START));
					edge.dispatchEvent(pointer("pointermove", 160, DRAG_END));
					edge.dispatchEvent(pointer("pointerup", 160, DRAG_END));
				});

				const committing = container.querySelectorAll<HTMLElement>('[tabindex="-1"]');
				expect(committing).toHaveLength(2);
				for (const screen of committing) {
					expect(screen.style.visibility).toBe("visible");
				}

				yield* Effect.promise(() =>
					waitFor(() => expect(messages).toEqual([{ type: "navigate-back" }])),
				);

				sendLocation("/", "", { index: 0 });
				yield* Effect.promise(() =>
					waitFor(() => expect(container.querySelectorAll('[tabindex="-1"]')).toHaveLength(1)),
				);
				expect(container.textContent).not.toContain("Item item-1");
			}),
		testTimeout,
	);

	it.live(
		"posts nothing when an edge drag is released below the commit threshold",
		() =>
			Effect.gen(function* () {
				const { setEdge, messages, container, sendLocation } = mount([
					{ component: ItemRoute, path: "/items/$itemId" },
				]);
				sendLocation("/");
				sendLocation("/items/item-1");
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("Item item-1")),
				);
				setEdge({ compact: true, edgeBack: true });

				const edge = container.querySelector('[data-plugin-edge="back"]');
				const root = container.firstElementChild;
				if (!(edge instanceof HTMLElement) || !(root instanceof HTMLElement)) {
					throw new Error("expected a plugin edge strip inside a router root");
				}
				Object.defineProperty(root, "clientWidth", { value: 300, configurable: true });

				act(() => {
					edge.dispatchEvent(pointer("pointerdown", 2, DRAG_START));
					edge.dispatchEvent(pointer("pointermove", 30, DRAG_END));
					edge.dispatchEvent(pointer("pointerup", 30, DRAG_END));
				});

				yield* waitForMessagePortMacrotask;
				expect(messages).toEqual([]);
			}),
		testTimeout,
	);

	it.live(
		"keeps exactly one screen per history entry across back and forward",
		() =>
			Effect.gen(function* () {
				const { container, sendLocation } = mount([
					{ component: ItemRoute, path: "/items/$itemId" },
				]);
				sendLocation("/", "", { index: 0 });
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("Greeted 0 times.")),
				);

				sendLocation("/items/item-1", "", { index: 1 });
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("Item item-1")),
				);

				sendLocation("/", "", { index: 0 });
				yield* Effect.promise(() =>
					waitFor(() => expect(container.querySelectorAll('[tabindex="-1"]')).toHaveLength(1)),
				);

				sendLocation("/items/item-1", "", { index: 1 });
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toContain("Item item-1")),
				);

				sendLocation("/", "", { index: 0 });
				yield* Effect.promise(() =>
					waitFor(() => expect(container.querySelectorAll('[tabindex="-1"]')).toHaveLength(1)),
				);
				expect(mountCount).toBe(1);
			}),
		testTimeout,
	);
});
