import { Schema } from "effect";

import {
	EntitySchemaSlug,
	EventSchemaSlug,
	PluginId,
	PluginPackageId,
	RelationshipSchemaSlug,
	SavedViewId,
	SignalSchemaSlug,
} from "../../schema/brands";
import type { JsonValue } from "../../schema/json";
import { strictStruct } from "../../schema/utils";

export const KernelDefinitionOwner = strictStruct({ kind: Schema.Literal("kernel") });

export const DefinitionOwner = Schema.Union([
	KernelDefinitionOwner,
	strictStruct({ pluginId: PluginId, kind: Schema.Literal("plugin") }),
]);
export type DefinitionOwner = typeof DefinitionOwner.Type;

export const SelfDefinitionOwner = strictStruct({ kind: Schema.Literal("self") });

export const AuthoredDefinitionOwner = Schema.Union([KernelDefinitionOwner, SelfDefinitionOwner]);
export type AuthoredDefinitionOwner = typeof AuthoredDefinitionOwner.Type;

export const AuthoredEntitySchemaReference = strictStruct({
	slug: EntitySchemaSlug,
	owner: AuthoredDefinitionOwner,
});
export type AuthoredEntitySchemaReference = typeof AuthoredEntitySchemaReference.Type;

export const PluginPackageReference = strictStruct({
	packageId: PluginPackageId,
	scope: Schema.Literals(["system", "user"]),
});
export type PluginPackageReference = typeof PluginPackageReference.Type;

const PackageDefinitionOwner = strictStruct({
	kind: Schema.Literal("package"),
	...PluginPackageReference.fields,
});

export const PluginIdentityReference = Schema.Union([
	SelfDefinitionOwner,
	strictStruct({ pluginId: PluginId, kind: Schema.Literal("local") }),
	PackageDefinitionOwner,
]);
export type PluginIdentityReference = typeof PluginIdentityReference.Type;

export const DeclaredDefinitionOwner = Schema.Union([
	SelfDefinitionOwner,
	KernelDefinitionOwner,
	PackageDefinitionOwner,
]);
export type DeclaredDefinitionOwner = typeof DeclaredDefinitionOwner.Type;

export const DeclaredEntitySchemaReference = strictStruct({
	slug: EntitySchemaSlug,
	owner: DeclaredDefinitionOwner,
});
export type DeclaredEntitySchemaReference = typeof DeclaredEntitySchemaReference.Type;

export const ResolvedDefinitionOwner = Schema.Union([DefinitionOwner, PackageDefinitionOwner]);
export type ResolvedDefinitionOwner = typeof ResolvedDefinitionOwner.Type;

export const ResolvedEntitySchemaReference = strictStruct({
	slug: EntitySchemaSlug,
	owner: ResolvedDefinitionOwner,
});
export type ResolvedEntitySchemaReference = typeof ResolvedEntitySchemaReference.Type;

export const QueryOwnerReference = Schema.Union([PluginIdentityReference, KernelDefinitionOwner]);
export type QueryOwnerReference = typeof QueryOwnerReference.Type;

export const EntitySchemaReference = strictStruct({
	owner: DefinitionOwner,
	slug: EntitySchemaSlug,
});
export type EntitySchemaReference = typeof EntitySchemaReference.Type;

export const EventSchemaReference = strictStruct({
	slug: EventSchemaSlug,
	owner: DefinitionOwner,
	entitySchemaSlug: EntitySchemaSlug,
});
export type EventSchemaReference = typeof EventSchemaReference.Type;

export const AuthoredEventSchemaReference = strictStruct({
	slug: EventSchemaSlug,
	owner: AuthoredDefinitionOwner,
	entitySchemaSlug: EntitySchemaSlug,
});
export type AuthoredEventSchemaReference = typeof AuthoredEventSchemaReference.Type;

export const QueryEventSchemaReference = strictStruct({
	slug: EventSchemaSlug,
	owner: QueryOwnerReference,
	entitySchemaSlug: EntitySchemaSlug,
});
export type QueryEventSchemaReference = typeof QueryEventSchemaReference.Type;

export const RelationshipSchemaReference = strictStruct({
	owner: DefinitionOwner,
	slug: RelationshipSchemaSlug,
});
export type RelationshipSchemaReference = typeof RelationshipSchemaReference.Type;

export const AuthoredRelationshipSchemaReference = strictStruct({
	slug: RelationshipSchemaSlug,
	owner: AuthoredDefinitionOwner,
});
export type AuthoredRelationshipSchemaReference = typeof AuthoredRelationshipSchemaReference.Type;

export const QueryRelationshipSchemaReference = strictStruct({
	owner: QueryOwnerReference,
	slug: RelationshipSchemaSlug,
});
export type QueryRelationshipSchemaReference = typeof QueryRelationshipSchemaReference.Type;

export const SignalSchemaReference = strictStruct({
	owner: DefinitionOwner,
	slug: SignalSchemaSlug,
});
export type SignalSchemaReference = typeof SignalSchemaReference.Type;

export const DeclarationReference = strictStruct({ slug: Schema.String, owner: DefinitionOwner });
export type DeclarationReference = typeof DeclarationReference.Type;

export const SavedViewReference = Schema.Union([
	strictStruct({ slug: Schema.String, kind: Schema.Literal("kernel") }),
	strictStruct({ pluginId: PluginId, slug: Schema.String, kind: Schema.Literal("plugin") }),
]);
export type SavedViewReference = typeof SavedViewReference.Type;

export const definitionOwner = (pluginId: null | string): DefinitionOwner =>
	pluginId === null ? { kind: "kernel" } : { kind: "plugin", pluginId: PluginId.make(pluginId) };

export const resolveSelfOwner =
	(pluginId: string) =>
	(owner: AuthoredDefinitionOwner): DefinitionOwner =>
		owner.kind === "self" ? definitionOwner(pluginId) : owner;

export const resolveDeclaredOwner =
	(pluginId: string) =>
	(owner: DeclaredDefinitionOwner): ResolvedDefinitionOwner =>
		owner.kind === "self" ? definitionOwner(pluginId) : owner;

export const resolveSelfReference =
	(pluginId: string) =>
	(reference: PluginIdentityReference): PluginIdentityReference =>
		reference.kind === "self" ? { kind: "local", pluginId: PluginId.make(pluginId) } : reference;

export const declaredOwnerPluginId = <Id>(
	pluginId: Id,
	owner: DeclaredDefinitionOwner,
	packages: (reference: PluginPackageReference) => Id | undefined,
) => {
	if (owner.kind === "self") {
		return pluginId;
	}
	return owner.kind === "kernel" ? null : packages(owner);
};

export const definitionOwnerPluginId = (owner: DefinitionOwner): null | PluginId =>
	owner.kind === "plugin" ? owner.pluginId : null;

export const ownerIdentityReference = (owner: ResolvedDefinitionOwner): QueryOwnerReference =>
	owner.kind === "plugin" ? { kind: "local", pluginId: owner.pluginId } : owner;

export const definitionKey = (
	kind: string,
	owner: ResolvedDefinitionOwner,
	...localSlugs: readonly string[]
) =>
	owner.kind === "package"
		? identityTupleKey(kind, owner.kind, owner.scope, owner.packageId, ...localSlugs)
		: identityTupleKey(kind, owner.kind, definitionOwnerPluginId(owner), ...localSlugs);

export const sameDeclaration = (left: DeclarationReference, right: DeclarationReference) =>
	definitionKey("declaration", left.owner, left.slug) ===
	definitionKey("declaration", right.owner, right.slug);

export const builtinSavedViewReference = (
	pluginId: null | string,
	slug: string,
): SavedViewReference =>
	pluginId === null
		? { slug, kind: "kernel" }
		: { slug, kind: "plugin", pluginId: PluginId.make(pluginId) };

export const savedViewReferenceKey = (reference: SavedViewReference) =>
	identityTupleKey(
		reference.kind,
		reference.kind === "plugin" ? reference.pluginId : null,
		reference.slug,
	);

export const identityTupleKey = (...components: readonly JsonValue[]) => JSON.stringify(components);

export const pluginPackageKey = (reference: PluginPackageReference) =>
	identityTupleKey(reference.scope, reference.packageId);

export const builtinSavedViewId = (userId: string, owner: DefinitionOwner, slug: string) =>
	SavedViewId.make(
		`builtin:${[userId, owner.kind, definitionOwnerPluginId(owner) ?? "", slug]
			.map((component) => `${Array.from(component).length}:${component}`)
			.join("")}`,
	);
