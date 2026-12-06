import type { DbError } from "@ryot-app/contract/errors";
import {
	type ClientPageOperationTarget,
	ClientPagePreparationError,
	type ClientPageTarget,
} from "@ryot-app/contract/modules/pages/schemas";
import { comparePluginRoutePaths } from "@ryot-app/contract/modules/plugins/manifest";
import {
	type EntityId,
	type EntitySchemaSlug,
	PluginId,
	type PluginPackageId,
} from "@ryot-app/contract/schema/brands";
import { compareCodeUnits } from "@ryot-app/ts-utils/order";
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

export const resolvePluginPageTarget = <E, R>(input: {
	readonly resolvePackage: ResolveUserPackage;
	readonly plugins: ReadonlyArray<AvailablePlugin>;
	readonly findEntity: (entityId: EntityId) => Effect.Effect<null | PageEntity, E, R>;
	readonly target: Exclude<ClientPageTarget, { readonly kind: "saved-view" | "page-preview" }>;
}): Effect.Effect<ResolvedPluginPageTarget, E | DbError | ClientPagePreparationError, R> =>
	Effect.gen(function* () {
		if (input.target.kind === "plugin-route") {
			const target = input.target;
			const { plugin, client } = yield* resolvePluginRoutePlugin({
				plugins: input.plugins,
				packageId: target.packageId,
				resolvePackage: input.resolvePackage,
			});
			for (const [pattern, exportName] of Object.entries(client.routes ?? {}).sort(
				([left], [right]) => comparePluginRoutePaths(left, right),
			)) {
				const params = matchRoute(pattern, target.path);
				if (params !== null) {
					return { plugin, params, exportName, entity: null, kind: "plugin" as const };
				}
			}
			const exportName = client.notFoundPage;
			if (exportName) {
				return { plugin, exportName, params: {}, entity: null, kind: "plugin" as const };
			}
			return yield* failure({
				path: target.path,
				pluginId: plugin.id,
				code: "plugin-route-not-registered",
			});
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
