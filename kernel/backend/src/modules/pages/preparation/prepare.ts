import type { DbError } from "@ryot-io/contract/errors";
import {
	type ClientPageOperationTarget,
	ClientPagePreparationError,
	type ClientPageTarget,
} from "@ryot-io/contract/modules/pages/schemas";
import { comparePluginRoutePaths } from "@ryot-io/contract/modules/plugins/manifest/route-paths";
import {
	type EntityId,
	type EntitySchemaSlug,
	PluginId,
	type PluginPackageId,
} from "@ryot-io/contract/schema/brands";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { Effect } from "effect";

import type {
	AvailablePlugin,
	PluginRuntimeResolver,
} from "#modules/plugins/catalog/runtime-resolver";

import { getKernelEntityRenderer } from "./kernel-renderers";

type PageEntity = {
	readonly entityId: EntityId;
	readonly entitySchemaSlug: EntitySchemaSlug;
	readonly entitySchemaPluginId: null | string;
};

const failure = (reason: ClientPagePreparationError["reason"]) =>
	new ClientPagePreparationError({ reason });

export const clientPageOperationTargets = (
	plugins: ReadonlyArray<AvailablePlugin>,
): readonly ClientPageOperationTarget[] =>
	plugins
		.filter(({ health }) => health === "ready")
		.map(({ id, packageId, contentHash, installationId }) => ({
			packageId,
			contentHash,
			installationId,
			pluginId: PluginId.make(id),
		}))
		.sort((left, right) => compareCodeUnits(left.pluginId, right.pluginId));

export const operationTargetsCurrent = (
	current: ReadonlyArray<AvailablePlugin>,
	recorded: ReadonlyArray<ClientPageOperationTarget>,
) => {
	const available = clientPageOperationTargets(current);
	return recorded.every((target) =>
		available.some(
			(candidate) =>
				candidate.pluginId === target.pluginId &&
				candidate.packageId === target.packageId &&
				candidate.contentHash === target.contentHash &&
				candidate.installationId === target.installationId,
		),
	);
};

const matchRoute = (pattern: string, path: string) => {
	const patternSegments = pattern.split("/").filter(Boolean);
	const pathSegments = path.split("/").filter(Boolean);
	if (patternSegments.length !== pathSegments.length) {
		return null;
	}
	const params: Record<string, string> = {};
	for (const [index, expected] of patternSegments.entries()) {
		const actual = pathSegments[index];
		if (actual === undefined) {
			return null;
		}
		if (expected.startsWith("$")) {
			try {
				params[expected.slice(1)] = decodeURIComponent(actual);
			} catch {
				params[expected.slice(1)] = actual;
			}
		} else if (expected !== actual) {
			return null;
		}
	}
	return params;
};

type ResolveUserPackage = (
	packageId: PluginPackageId,
) => ReturnType<PluginRuntimeResolver["Service"]["resolveUserPackage"]>;

type ResolvedPluginPageTarget =
	| {
			readonly sourceHash: string;
			readonly rendererName: string;
			readonly kind: "kernel-entity";
			readonly params: Readonly<Record<string, string>>;
			readonly entity: {
				readonly entityId: EntityId;
				readonly ownerPluginId: null;
				readonly entitySchemaSlug: EntitySchemaSlug;
			};
	  }
	| {
			readonly kind: "plugin";
			readonly exportName: string;
			readonly plugin: AvailablePlugin;
			readonly params: Readonly<Record<string, string>>;
			readonly entity: null | {
				readonly entityId: EntityId;
				readonly ownerPluginId: string;
				readonly entitySchemaSlug: EntitySchemaSlug;
			};
	  };

export const resolvePluginRoutePlugin = Effect.fn(function* (input: {
	readonly packageId: PluginPackageId;
	readonly resolvePackage: ResolveUserPackage;
	readonly plugins: ReadonlyArray<AvailablePlugin>;
}) {
	const selected = yield* input.resolvePackage(input.packageId);
	if (selected.kind !== "effective") {
		return yield* failure({ packageId: input.packageId, code: "plugin-package-unavailable" });
	}
	const plugin = input.plugins.find(({ id }) => id === selected.pluginId);
	if (plugin?.health !== "ready" || !plugin.manifest.client) {
		return yield* failure({ code: "plugin-unavailable", pluginId: selected.pluginId });
	}
	return { plugin, client: plugin.manifest.client };
});

type PluginClient = NonNullable<AvailablePlugin["manifest"]["client"]>;

/** The export a route table maps `path` to, with its route parameters, or null. */
export const registeredPluginRoute = (
	routes: Readonly<Record<string, string>>,
	path: string,
): null | { readonly exportName: string; readonly params: Readonly<Record<string, string>> } => {
	for (const [pattern, exportName] of Object.entries(routes).sort(([left], [right]) =>
		comparePluginRoutePaths(left, right),
	)) {
		const params = matchRoute(pattern, path);
		if (params !== null) {
			return { params, exportName };
		}
	}
	return null;
};

/** The export a plugin's client routes `path` to, with its route parameters, or null. */
const matchPluginRoute = (client: PluginClient, path: string) => {
	const exportName = client.notFoundPage;
	return (
		registeredPluginRoute(client.routes ?? {}, path) ??
		(exportName ? { exportName, params: {} } : null)
	);
};

/** The export a plugin's client routes `path` to, with its route parameters. */
export const resolvePluginRoute = (
	plugin: Pick<AvailablePlugin, "id">,
	client: PluginClient,
	path: string,
) => {
	const route = matchPluginRoute(client, path);
	return route === null
		? Effect.fail(failure({ path, pluginId: plugin.id, code: "plugin-route-not-registered" }))
		: Effect.succeed(route);
};

/** Whether a plugin's client shows a screen at its root route, where a preview of it opens. */
export const rootRouteResolves = (client: null | undefined | PluginClient) =>
	client !== null && client !== undefined && matchPluginRoute(client, "/") !== null;

export const resolvePluginPageTarget = <E, R>(input: {
	readonly resolvePackage: ResolveUserPackage;
	readonly plugins: ReadonlyArray<AvailablePlugin>;
	readonly findEntity: (entityId: EntityId) => Effect.Effect<null | PageEntity, E, R>;
	readonly target: Extract<ClientPageTarget, { readonly kind: "entity" | "plugin-route" }>;
}): Effect.Effect<ResolvedPluginPageTarget, E | DbError | ClientPagePreparationError, R> =>
	Effect.gen(function* () {
		if (input.target.kind === "plugin-route") {
			const { plugin, client } = yield* resolvePluginRoutePlugin({
				plugins: input.plugins,
				packageId: input.target.packageId,
				resolvePackage: input.resolvePackage,
			});
			const route = yield* resolvePluginRoute(plugin, client, input.target.path);
			return { ...route, plugin, entity: null, kind: "plugin" as const };
		}

		const entity = yield* input.findEntity(input.target.entityId);
		if (!entity) {
			return yield* failure({ code: "entity-not-found", entityId: input.target.entityId });
		}
		if (entity.entitySchemaPluginId === null) {
			const renderer = getKernelEntityRenderer(entity.entitySchemaSlug);
			if (!renderer) {
				return yield* failure({
					ownerPluginId: null,
					entityId: entity.entityId,
					code: "entity-detail-page-not-registered",
					entitySchemaSlug: entity.entitySchemaSlug,
				});
			}
			return {
				params: {},
				rendererName: renderer.name,
				kind: "kernel-entity" as const,
				sourceHash: renderer.sourceHash,
				entity: {
					ownerPluginId: null,
					entityId: entity.entityId,
					entitySchemaSlug: entity.entitySchemaSlug,
				},
			};
		}
		const owner = input.plugins.find(({ id }) => id === entity.entitySchemaPluginId);
		if (owner?.health !== "ready" || !owner.manifest.client) {
			return yield* failure({
				entityId: entity.entityId,
				code: "entity-owner-unavailable",
				ownerPluginId: entity.entitySchemaPluginId,
			});
		}
		const exportName = owner.manifest.client.entities?.[entity.entitySchemaSlug]?.detailPage;
		if (!exportName) {
			return yield* failure({
				ownerPluginId: owner.id,
				entityId: entity.entityId,
				code: "entity-detail-page-not-registered",
				entitySchemaSlug: entity.entitySchemaSlug,
			});
		}
		return {
			params: {},
			exportName,
			plugin: owner,
			kind: "plugin" as const,
			entity: {
				ownerPluginId: owner.id,
				entityId: entity.entityId,
				entitySchemaSlug: entity.entitySchemaSlug,
			},
		};
	});
