import type { ContractPayload, ContractSuccess } from "@ryot-io/contract/client";
import {
	type PluginIdentityReference,
	SavedViewReference,
} from "@ryot-io/contract/modules/plugins/references";
import { PluginInstallationHealth } from "@ryot-io/contract/modules/plugins/schemas";
import {
	EntityId,
	PluginId,
	PluginPackageId,
	pluginPackageSegments,
	SandboxProviderId,
} from "@ryot-io/contract/schema/brands";
import { manifestCatalogs } from "@ryot-io/contract/testing";
import { Message } from "@ryot-io/i18n/message";
import {
	and,
	ascending,
	column,
	defineRecipe,
	eq,
	join,
	literal,
	pluginId,
	selectedField,
	selectedRows,
	table,
} from "@ryot-io/ryotql";
import { RowOwnership } from "@ryot-io/ryotql-recipes/codecs";
import { Effect, Result, Schema } from "effect";

import { manifestEnglish, manifestText } from "~/fixtures/kernel/manifest-text";
import { sourceLiteral } from "~/support/source-literal";

import type { Client } from "./auth";
import type { PluginPackageInput, PluginSourcePackage } from "./compiled-package";
import { approvedPackageUpdate } from "./plugin-approval";
import { pollUntil } from "./polling";
import { installPrivatePluginPackage } from "./private-plugin";
import { executeRyotQLRecipe } from "./ryotql";
import { providerSandboxScript, providerSandboxSource } from "./sandbox-provider";
import { uploadPrivatePluginPackage } from "./temporary-archive";
import { encodePluginSourceFiles, testPluginManifest, testPluginPackageId } from "./test-plugin";

type NamespaceInvocation = ContractPayload<"plugins", "invoke">;
type NamespaceInstallResult = Extract<
	ContractSuccess<"plugins", "install">,
	{ readonly status: "active" }
>;

const entity = table("entity", "namespaceEntity");
const definition = table("entitySchema", "namespaceDefinition");
const plugin = table("plugin", "namespacePlugin");
const installationTable = table("pluginInstallation", "namespaceInstallation");

const namespaceInstallationsRecipe = (() => {
	return defineRecipe({
		map: ({ installations }) => Result.succeed(installations.items),
		queries: {
			installations: selectedRows(installationTable, {
				limit: 100,
				orderBy: [ascending(column(installationTable, "id"))],
				where: eq(column(plugin, "status"), literal("active")),
				joins: [
					join("inner", plugin, eq(column(plugin, "id"), column(installationTable, "pluginId"))),
				],
				selection: {
					name: selectedField(column(plugin, "name"), Message),
					pluginId: selectedField(column(plugin, "id"), PluginId),
					version: selectedField(column(plugin, "version"), Schema.String),
					id: selectedField(column(installationTable, "id"), Schema.String),
					packageId: selectedField(column(plugin, "packageId"), PluginPackageId),
					contentHash: selectedField(column(plugin, "contentHash"), Schema.String),
					activationId: selectedField(column(plugin, "activationId"), Schema.String),
					isHidden: selectedField(column(installationTable, "isHidden"), Schema.Boolean),
					scope: selectedField(column(plugin, "scope"), Schema.Literals(["system", "user"])),
					activeRevisionId: selectedField(column(plugin, "activeRevisionId"), Schema.String),
					health: selectedField(column(installationTable, "health"), PluginInstallationHealth),
					isInitialized: selectedField(column(installationTable, "isInitialized"), Schema.Boolean),
					homeSavedView: selectedField(
						column(installationTable, "homeSavedView"),
						Schema.NullOr(SavedViewReference),
					),
					incompatibilityReason: selectedField(
						column(installationTable, "incompatibilityReason"),
						Schema.NullOr(Schema.Literal("package-identity-conflict")),
					),
				},
			}),
		},
	});
})();

export const listNamespaceInstallations = (client: Client) =>
	executeRyotQLRecipe(client, namespaceInstallationsRecipe, {});

const namespaceProvider = table("sandboxProvider", "namespaceProvider");
const namespaceRelationship = table("relationship", "namespaceRelationship");
const namespaceSubscription = table("notificationSubscription", "namespaceSubscription");
export const namespaceProvidersRecipe = (reference: PluginIdentityReference) => {
	return defineRecipe({
		map: ({ providers }) => Result.succeed(providers.items),
		queries: {
			providers: selectedRows(namespaceProvider, {
				limit: 100,
				orderBy: [ascending(column(namespaceProvider, "id"))],
				where: and(
					eq(column(namespaceProvider, "pluginId"), pluginId(reference)),
					eq(column(namespaceProvider, "slug"), literal("catalog")),
				),
				selection: {
					id: selectedField(column(namespaceProvider, "id"), SandboxProviderId),
					root: selectedField(column(namespaceProvider, "rootEntitySchemaSlug"), Schema.String),
				},
			}),
		},
	});
};
export const namespaceRelationshipsRecipe = (reference: PluginIdentityReference) => {
	return defineRecipe({
		map: ({ relationships }) => Result.succeed(relationships.items),
		queries: {
			relationships: selectedRows(namespaceRelationship, {
				limit: 100,
				orderBy: [ascending(column(namespaceRelationship, "id"))],
				where: eq(column(namespaceRelationship, "relationshipSchemaPluginId"), pluginId(reference)),
				selection: {
					sourceId: selectedField(column(namespaceRelationship, "sourceEntityId"), EntityId),
					targetId: selectedField(column(namespaceRelationship, "targetEntityId"), EntityId),
					ownership: selectedField(column(namespaceRelationship, "ownership"), RowOwnership),
					slug: selectedField(
						column(namespaceRelationship, "relationshipSchemaSlug"),
						Schema.String,
					),
				},
			}),
		},
	});
};
export const namespaceEntityGraphRecipe = (reference: PluginIdentityReference) => {
	return defineRecipe({
		map: ({ entities }) => Result.succeed(entities.items),
		queries: {
			entities: selectedRows(entity, {
				limit: 100,
				orderBy: [ascending(column(entity, "id"))],
				where: eq(column(entity, "entitySchemaPluginId"), pluginId(reference)),
				selection: {
					id: selectedField(column(entity, "id"), EntityId),
					ownership: selectedField(column(entity, "ownership"), RowOwnership),
					slug: selectedField(column(entity, "entitySchemaSlug"), Schema.String),
					externalId: selectedField(column(entity, "externalId"), Schema.NullOr(Schema.String)),
					providerId: selectedField(column(entity, "providerId"), Schema.NullOr(SandboxProviderId)),
				},
			}),
		},
	});
};
export const namespaceSubscriptionsRecipe = (reference: PluginIdentityReference) => {
	return defineRecipe({
		map: ({ subscriptions }) => Result.succeed(subscriptions.items),
		queries: {
			subscriptions: selectedRows(namespaceSubscription, {
				limit: 100,
				orderBy: [ascending(column(namespaceSubscription, "id"))],
				where: and(
					eq(column(namespaceSubscription, "signalSchemaSlug"), literal("tasted")),
					eq(column(namespaceSubscription, "signalSchemaPluginId"), pluginId(reference)),
				),
				selection: {
					isActive: selectedField(column(namespaceSubscription, "isActive"), Schema.Boolean),
					pluginId: selectedField(column(namespaceSubscription, "signalSchemaPluginId"), PluginId),
				},
			}),
		},
	});
};

export const namespaceBottlesRecipe = (input: {
	readonly joinDefinitions?: boolean;
	readonly reference: PluginIdentityReference;
}) => {
	return defineRecipe({
		map: ({ bottles }) => Result.succeed(bottles.items),
		queries: {
			bottles: selectedRows(entity, {
				limit: 100,
				orderBy: [ascending(column(entity, "id"))],
				where: and(
					eq(column(entity, "entitySchemaSlug"), literal("bottle")),
					eq(column(entity, "entitySchemaPluginId"), pluginId(input.reference)),
				),
				joins: input.joinDefinitions
					? [
							join(
								"inner",
								definition,
								and(
									eq(column(entity, "entitySchemaSlug"), column(definition, "slug")),
									eq(column(entity, "entitySchemaPluginId"), column(definition, "pluginId")),
								),
							),
						]
					: [],
				selection: {
					id: selectedField(column(entity, "id"), Schema.String),
					name: selectedField(column(entity, "name"), Schema.String),
					properties: selectedField(column(entity, "properties"), Schema.Unknown),
					owner: selectedField(column(entity, "entitySchemaPluginId"), Schema.String),
				},
			}),
		},
	});
};

const otherEntity = table("entity", "namespaceOtherEntity");
export const namespacePairRecipe = (input: {
	readonly a: PluginIdentityReference;
	readonly b: PluginIdentityReference;
}) => {
	return defineRecipe({
		map: ({ pairs }) => Result.succeed(pairs.items),
		queries: {
			pairs: selectedRows(entity, {
				limit: 100,
				orderBy: [ascending(column(entity, "id")), ascending(column(otherEntity, "id"))],
				where: and(
					eq(column(entity, "entitySchemaSlug"), literal("bottle")),
					eq(column(entity, "entitySchemaPluginId"), pluginId(input.a)),
				),
				selection: {
					aName: selectedField(column(entity, "name"), Schema.String),
					bName: selectedField(column(otherEntity, "name"), Schema.String),
				},
				joins: [
					join(
						"inner",
						otherEntity,
						and(
							eq(column(otherEntity, "entitySchemaSlug"), literal("bottle")),
							eq(column(otherEntity, "entitySchemaPluginId"), pluginId(input.b)),
						),
					),
				],
			}),
		},
	});
};

const operationSource = (label: string) => `
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { createEventChange, deleteEventChange, existingEntity, updateEventChange, type ChangeSet } from "@ryot-io/plugin-backend-sdk/core";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { genericImportSealReference } from "@ryot-io/plugin-backend-sdk/imports";
import { EntityId, EventId } from "@ryot-io/plugin-kit/schema";
const Input = Schema.Struct({
  action: Schema.optional(Schema.String),
  entityId: Schema.optional(Schema.String),
  eventId: Schema.optional(Schema.String),
  targetEntityId: Schema.optional(Schema.String),
  externalId: Schema.optional(Schema.String),
  kernelInput: Schema.optional(Schema.Unknown),
});
const changesFor = (input: typeof Input.Type): ChangeSet | undefined => {
  if (input.action === "global") {
    return { globalEntities: [{ name: "Forbidden global bottle", entitySchemaSlug: "bottle", externalId: input.externalId ?? "forbidden", properties: {}, populatedAt: null }] };
  }
  if (input.action === "create-event" && input.entityId) {
    return { events: { changes: [createEventChange("tasted", { eventSchemaSlug: "tasted", entity: existingEntity(EntityId.make(input.entityId)), properties: { note: ${JSON.stringify(label)} } })] } };
  }
  if (input.action === "update-event" && input.eventId) {
    return { events: { changes: [updateEventChange(EventId.make(input.eventId), { properties: { remove: [], set: { note: ${JSON.stringify(label)} } } })] } };
  }
  if (input.action === "delete-event" && input.eventId) {
    return { events: { changes: [deleteEventChange(EventId.make(input.eventId))] } };
  }
  if (input.action === "relationship" && input.entityId && input.targetEntityId) {
    return { relationships: { upserts: [{ relationshipSchemaSlug: "bottled-by", source: existingEntity(EntityId.make(input.entityId)), target: existingEntity(EntityId.make(input.targetEntityId)), properties: {}, propertiesMode: "replace" }] } };
  }
  return undefined;
};
export default defineOperation({
  name: "Whiskey operation",
  slug: "inspect",
  public: { auth: "user", demoAccess: "allowed", title: "Fixture operation", description: "Inspect exact namespace", hints: { idempotent: false, destructive: false } },
  input: Input,
  output: Schema.Unknown,
  run: (input, host) => Effect.gen(function* () {
    if (input.action === "kernel-child" && input.kernelInput) {
      const kernelInput = yield* Schema.decodeUnknownEffect(genericImportSealReference.input)(input.kernelInput);
      return { output: yield* (host.executeWorkflow?.(genericImportSealReference.workflowSlug, genericImportSealReference, kernelInput) ?? Effect.fail(new Error("Kernel workflow capability unavailable"))) };
    }
    const changes = changesFor(input);
    return { output: { label: ${JSON.stringify(label)} }, ...(changes ? { changes } : {}) };
  }),
});
`;

const bootstrapSource = (label: string, strength: string | number, opaque: string) => `
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
export default defineOperation({
  name: "Whiskey bootstrap",
  slug: "bootstrap", input: Schema.Struct({}), output: Schema.Null,
  run: (_input, host) => Effect.gen(function* () {
    const config = yield* host.getPluginConfig({ optional: ["bootstrapGateUrl"] });
    if (typeof config.bootstrapGateUrl === "string") yield* host.httpCall("GET", config.bootstrapGateUrl);
    return { output: null, changes: { entities: { ensures: [
      { name: ${JSON.stringify(`${label} bottle`)}, entitySchemaSlug: "bottle", properties: { strength: ${JSON.stringify(strength)}, opaque: ${JSON.stringify(opaque)} } },
      { name: ${JSON.stringify(`${label} distillery`)}, entitySchemaSlug: "distillery", properties: {} },
    ] } } };
  }),
});
`;

const offlineImportSource = {
	slug: "import",
	name: manifestText("Import"),
	description: manifestText("Offline import"),
	inputSchema: { fields: {}, unknownKeys: "strict" },
};

const kernelWriteImportSource = {
	slug: "kernel-write",
	name: manifestText("Kernel writes"),
	description: manifestText("Restricted kernel import children"),
	inputSchema: {
		unknownKeys: "strict",
		fields: {
			ownEntityId: {
				type: "string",
				validation: { required: true },
				label: manifestText("Own bottle"),
				description: "Own existing bottle",
			},
			foreignEntityId: {
				type: "string",
				validation: { required: true },
				label: manifestText("Foreign bottle"),
				description: "Foreign existing bottle",
			},
		},
	},
};

const importSource = `
import { genericImportSealReference, genericImportWorkflowInputSchema, genericImportWorkflowResultSchema } from "@ryot-io/plugin-backend-sdk/imports";
import { Effect, defineWorkflow, defineOperationReference } from "@ryot-io/plugin-backend-sdk/workflow";
const checkpoint = defineOperationReference({ operationSlug: "checkpoint", input: genericImportWorkflowInputSchema, output: genericImportSealReference.input });
export default defineWorkflow({
  name: "Whiskey import",
  slug: "import", importSources: [${sourceLiteral(offlineImportSource)}], input: genericImportWorkflowInputSchema, output: genericImportWorkflowResultSchema,
  run: (input, replay) => Effect.gen(function* () {
    yield* replay.activity("checkpoint", checkpoint, input);
    const sealed = yield* replay.child("seal", genericImportSealReference, { operation: { action: "seal" }, runId: input.runId, command: input.command });
    return { output: { summary: sealed.summary, issues: [] } };
  }),
});
`;

const checkpointSource = `
import { genericImportWorkflowInputSchema, genericImportSealReference } from "@ryot-io/plugin-backend-sdk/imports";
import { configValuesSchema } from "@ryot-io/plugin-backend-sdk/core";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
export default defineOperation({ name: "Whiskey checkpoint", slug: "checkpoint", input: genericImportWorkflowInputSchema, output: genericImportSealReference.input, run: (input, host, execution) => Effect.gen(function* () {
  const request = { runId: input.runId, command: input.command, operation: { action: "seal" as const } };
  const config = yield* host.getPluginConfig({ optional: ["checkpointUrl", "writerMarker"] });
  if (typeof config.checkpointUrl === "string") {
    const body = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Struct({ request: genericImportSealReference.input, scriptId: Schema.String, config: configValuesSchema })) )({ request, scriptId: execution.sandboxScriptId, config });
    yield* host.httpCall("POST", config.checkpointUrl, { body, headers: { "Content-Type": "application/json" } });
  }
  return { output: request };
}) });
`;

const integrationSource = (label: string) => `
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
export default defineOperation({ name: "Whiskey integration", slug: "inspect-integration", public: { auth: "integration", title: "Fixture operation", description: "Inspect an exact integration installation", hints: { idempotent: true, destructive: false } }, input: Schema.Struct({ integrationId: Schema.String }), output: Schema.Struct({ integrationId: Schema.String, label: Schema.String }), run: (input) => Effect.succeed({ output: { integrationId: input.integrationId, label: ${JSON.stringify(label)} } }) });
`;

const kernelWriteChunksSource = (label: string, strength: string | number) => `
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { readArtifact, sandboxScratchManifestSchema, writeScratchChunks } from "@ryot-io/plugin-backend-sdk/filesystem";
import { genericImportChunkSchema, type GenericImportWriteItem } from "@ryot-io/plugin-backend-sdk/imports";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
const Source = Schema.Struct({ ownEntityId: Schema.String, foreignEntityId: Schema.String });
export default defineOperation({
  name: "Whiskey kernel writes",
  slug: "kernel-write-chunks", input: Schema.Struct({ artifactHandle: Schema.String, occurredAt: Schema.String }), output: sandboxScratchManifestSchema,
  run: (input) => Effect.gen(function* () {
    const source = yield* Schema.decodeEffect(Schema.fromJsonString(Source))(new TextDecoder().decode(yield* readArtifact));
    const entity = (operationId: string, name: string, extras: Partial<GenericImportWriteItem["entities"][number]> = {}): GenericImportWriteItem["entities"][number] => ({ alias: "root", entitySchemaSlug: "bottle", name, properties: { strength: ${JSON.stringify(strength)} }, operationId, outcome: { unit: "entities", recordKind: "bottle" }, ...extras });
    const event = (operationId: string, extras: Partial<GenericImportWriteItem["events"][number]> = {}): GenericImportWriteItem["events"][number] => ({ entityAlias: "root", eventSchemaSlug: "tasted", properties: { note: "kernel child" }, occurredAt: input.occurredAt, operationId, outcome: { unit: "events", recordKind: "tasted" }, ...extras });
    const item = (recordId: string, itemIndex: number, entities: GenericImportWriteItem["entities"], events: GenericImportWriteItem["events"]): GenericImportWriteItem => ({ recordId, itemIndex, entities, events, relationships: [], sourceLabel: "Whiskey kernel writes", sourceIdentifier: recordId, subjectEntityAlias: "root" });
    const contents = yield* Schema.encodeEffect(Schema.fromJsonString(genericImportChunkSchema))({ failures: [], items: [
      item("own", 0, [entity("own-entity", ${JSON.stringify(`${label} kernel child`)})], [event("own-event")]),
      item("foreign", 1, [entity("foreign-entity", "Existing own bottle", { entityId: source.ownEntityId, existingOnly: true })], [event("foreign-event", { subjectEntityId: source.foreignEntityId })]),
      item("global", 2, [entity("global-entity", ${JSON.stringify(`${label} forbidden global`)}, { scope: "global" })], []),
    ] });
    return { output: yield* writeScratchChunks([{ name: "kernel-write.json", contents }]) };
  }),
});
`;

const kernelWriteWorkflowSource = `
import { genericImportApplyReference, genericImportCaptureReference, genericImportSealReference, genericImportWorkflowInputSchema, genericImportWorkflowResultSchema } from "@ryot-io/plugin-backend-sdk/imports";
import { Effect, defineOperationReference, defineWorkflow } from "@ryot-io/plugin-backend-sdk/workflow";
import { Schema } from "@ryot-io/plugin-kit/effect";
const chunks = defineOperationReference({ operationSlug: "kernel-write-chunks", input: Schema.Struct({ artifactHandle: Schema.String, occurredAt: Schema.String }), output: Schema.Struct({ chunkHandles: Schema.Array(Schema.String) }) });
export default defineWorkflow({ name: "Whiskey kernel write workflow", slug: "kernel-write", importSources: [${sourceLiteral(kernelWriteImportSource)}], input: genericImportWorkflowInputSchema, output: genericImportWorkflowResultSchema,
  run: (input, replay) => Effect.gen(function* () {
    const written = yield* replay.activity("chunks", chunks, { artifactHandle: input.sourcePayloadHandle, occurredAt: input.command.occurredAt });
    const attribution = { runId: input.runId, command: input.command };
    const issues: Array<(typeof genericImportWorkflowResultSchema.Type)["issues"][number]> = [];
    for (const [ordinal, handle] of written.chunkHandles.entries()) {
      const captured = yield* replay.child("capture-" + ordinal, genericImportCaptureReference, { ...attribution, operation: { action: "capture", phase: "application", ordinal, handle, captureId: "chunk-" + ordinal, checkpoint: {} } });
      const applied = yield* replay.child("apply-" + ordinal, genericImportApplyReference, { ...attribution, operation: { action: "apply", ordinal, batchId: "batch-" + ordinal, captureId: captured.captureId, inputFingerprint: captured.inputFingerprint } });
      issues.push(...applied.issues);
    }
    const sealed = yield* replay.child("seal", genericImportSealReference, { ...attribution, operation: { action: "seal" } });
    return { output: { summary: sealed.summary, issues } };
  }),
});
`;

const retainedSource = (label: string) => `
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { JsonValue } from "@ryot-io/plugin-kit/schema";
export default defineOperation({
  name: "Retained Whiskey script",
  slug: "retained", input: Schema.Struct({ gateUrl: Schema.String }), output: JsonValue,
  run: (input, host, execution) => Effect.gen(function* () {
    yield* host.httpCall("GET", input.gateUrl);
    const config = yield* host.getPluginConfig({ optional: ["writerMarker"] });
    return { output: { label: ${JSON.stringify(label)}, scriptId: execution.sandboxScriptId, config } };
  }),
});
`;

const retainedWriterSource = (label: string, strength: string | number) => `
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
export default defineOperation({
  name: "Retained Whiskey writer",
  slug: "retained-writer",
  public: { auth: "user", demoAccess: "protected", title: "Retained writer", description: "Write a bottle once its gate opens", hints: { idempotent: false, destructive: false } }, input: Schema.Struct({ gateUrl: Schema.String }), output: Schema.Unknown,
  run: (input, host, execution) => Effect.gen(function* () {
    yield* host.httpCall("GET", input.gateUrl);
    const config = yield* host.getPluginConfig({ optional: ["writerMarker"] });
    return {
      output: { label: ${JSON.stringify(label)}, scriptId: execution.sandboxScriptId, config },
      changes: { entity: { target: { kind: "create" }, name: ${JSON.stringify(`${label} retained bottle`)}, entitySchemaSlug: "bottle", properties: { strength: ${JSON.stringify(strength)} } } },
    };
  }),
});
`;

const policySource = (label: string) => `
import { defineAutomationPolicy } from "@ryot-io/plugin-backend-sdk/automation";
import { Effect } from "@ryot-io/plugin-kit/effect";
export default defineAutomationPolicy({ name: "Whiskey policy", slug: "policy", trigger: { position: 0, targets: [{ owner: { kind: "self" }, resource: "event", operation: "create", eventSchemaSlug: "tasted", entitySchemaSlug: "bottle" }], inputProjection: { event: { properties: ["note"] } } }, run: ({ automation, items }) => Effect.succeed({ items: items.map(({ itemIdentity, payload }) => {
  const itemAutomation = { ...automation, payload };
  return {
    itemIdentity,
    decision: itemAutomation.payload.resource === "event" && itemAutomation.payload.operation === "create"
      ? { action: "transform" as const, patch: { resource: "event" as const, draft: { properties: { remove: [], set: { note: ${JSON.stringify(`${label} policy`)} } } } } }
      : { action: "allow" as const },
  };
}) }) });
`;

const offlineIntegrationProvider = {
	slug: "import",
	name: manifestText("Import"),
	description: manifestText("Offline namespaced integration"),
	settingsSchema: {
		unknownKeys: "strict",
		fields: {
			marker: { type: "string", label: manifestText("Marker"), description: "Fixture marker" },
		},
	},
};

const afterSource = (label: string) => `
import { defineAutomation } from "@ryot-io/plugin-backend-sdk/automation";
import { Effect } from "@ryot-io/plugin-kit/effect";
export default defineAutomation({ name: "Whiskey after hook", slug: "after", integrationProviders: [${sourceLiteral(offlineIntegrationProvider)}], trigger: { targets: [{ owner: { kind: "self" }, resource: "event", operation: "create", eventSchemaSlug: "tasted", entitySchemaSlug: "bottle" }], inputProjection: { event: { properties: ["note"], compareProperties: [] } } }, run: ({ automation }) => Effect.sync(() => {
  const payload = automation.payload;
  if (payload.resource !== "event" || payload.operation !== "create") return {};
  return { changes: { signals: [{ schemaSlug: "tasted", discriminator: payload.after.id, subjectEntityId: payload.after.entityId, properties: { label: ${JSON.stringify(label)} } }] } };
}) });
`;

const formatterSource = `
import { defineAutomation } from "@ryot-io/plugin-backend-sdk/automation";
import { Effect } from "@ryot-io/plugin-kit/effect";
export default defineAutomation({ name: "Whiskey formatter", slug: "formatter", trigger: { targets: [{ owner: { kind: "self" }, operation: "emit", resource: "signal", signalSchemaSlug: "tasted" }], inputProjection: { signal: { properties: ["label"] } } }, run: ({ automation }) => Effect.succeed(automation.payload.resource === "signal" ? { changes: { notifications: [{ key: "e2e.tasting" }] } } : {}) });
`;

const clientRecipeSource = `
import { Schema, Result } from "@ryot-io/plugin-kit/effect";
import { and, ascending, column, defineRecipe, eq, literal, pluginId, selectedField, selectedRows, table } from "@ryot-io/plugin-kit/ryotql";
import type { PluginIdentityReference } from "@ryot-io/plugin-kit/schema";
const entity = table("entity", "contributorBottle");
export const contributorBottlesRecipe = (reference: PluginIdentityReference) => defineRecipe({
  map: ({ bottles }) => Result.succeed(bottles.items.map(({ name }) => name)),
  queries: { bottles: selectedRows(entity, {
    limit: 100, orderBy: [ascending(column(entity, "id"))],
    where: and(eq(column(entity, "entitySchemaSlug"), literal("bottle")), eq(column(entity, "entitySchemaPluginId"), pluginId(reference))),
    selection: { name: selectedField(column(entity, "name"), Schema.String) },
  }) },
});
`;

const clientSource = (label: string, packageId: PluginPackageId, contributor: boolean) => `
import { Schema } from "@ryot-io/plugin-kit/effect";
import { createRyotMutation, createRyotQuery, usePluginIdentity, useDeviceStorage, useRyotMutation, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { PluginScreenFrame } from "@ryot-io/plugin-client-sdk/screen";
import { PluginPackageId, type PluginIdentityReference } from "@ryot-io/plugin-kit/schema";
import { contributorBottlesRecipe } from "../../shared/query-recipes";
${contributor ? 'import Contributor from "@ryot-io/plugins/whiskey/catalog";' : ""}
const invoke = createRyotMutation<{ packageId: typeof PluginPackageId.Type }, { label: string }>(({ input, client }) => client.operations.invoke({ packageId: input.packageId, slug: "inspect", input: {}, inputSchema: Schema.Struct({}), output: Schema.Struct({ label: Schema.String }) }));
const bottlesQuery = createRyotQuery<PluginIdentityReference, readonly string[]>(({ input, client }) => client.data.query(contributorBottlesRecipe(input), {}));
export const Catalog = () => {
  const identity = usePluginIdentity(PluginPackageId.make(${JSON.stringify(packageId)}));
  const storage = useDeviceStorage({ pluginId: identity.pluginId, key: "selected", schema: Schema.String });
  const operation = useRyotMutation(invoke);
  const bottles = useRyotQuery(bottlesQuery, identity);
  return <section data-testid=${JSON.stringify(`catalog-${label}`)}>
    <p data-testid="contributor-owner">{identity.pluginId}</p>
    <p data-testid="storage-value">{storage.status === "ready" ? storage.value ?? "empty" : "loading"}</p>
    <p data-testid="bottle-names">{bottles.data?.join(",") ?? "loading"}</p>
    <button disabled={storage.status !== "ready"} onClick={() => { if (storage.status === "ready") void storage.set(${JSON.stringify(label)}); }}>Store ${label}</button>
    <button onClick={() => operation.mutate({ packageId: PluginPackageId.make(${JSON.stringify(packageId)}) })}>Invoke ${label}</button>
    <p data-testid="operation-result">{operation.data?.label ?? "idle"}</p>
  </section>;
};
export const Home = () => <PluginScreenFrame title="Whiskey"><Catalog />${contributor ? "<Contributor />" : ""}</PluginScreenFrame>;
export default Catalog;
`;

const namespacePackage = (input: {
	readonly label: string;
	readonly opaque: string;
	readonly revision?: 1 | 2;
	readonly bootstrap?: boolean;
	readonly uniqueSchema: string;
	readonly strength: string | number;
	readonly packageId: PluginPackageId;
	readonly dependency?: PluginPackageId;
	readonly httpOrigins?: ReadonlyArray<string>;
}): PluginPackageInput => {
	const entry = "backend/scripts/inspect.sandbox.ts";
	const bootstrapEntry = "backend/scripts/bootstrap.sandbox.ts";
	const providerEntry = "backend/providers/catalog/provider.sandbox.ts";
	const distilleryEntry = "backend/providers/distillery/provider.sandbox.ts";
	const distillerySource = providerSandboxSource({
		slug: "distillery",
		entitySchema: "distillery",
		name: manifestText("Distillery"),
		information: { source: "offline" },
		operations: [
			{
				operation: "details",
				result: { properties: {}, name: `${input.label} provider distillery` },
			},
		],
	});
	const catalogSource = providerSandboxSource({
		slug: "catalog",
		entitySchema: "bottle",
		name: manifestText("Catalog"),
		information: { source: "offline" },
		operations: [
			{
				operation: "details",
				result: {
					name: `${input.label} provider bottle`,
					properties: { opaque: input.opaque, strength: input.strength },
					childEntities: [
						{
							properties: {},
							name: `${input.label} child`,
							externalId: `${input.opaque}-child`,
							entitySchemaSlug: input.uniqueSchema,
						},
					],
					relatedEntityGroups: [
						{
							direction: "outgoing",
							coverage: { status: "complete" },
							synchronization: "authoritative",
							relationshipSchemaSlug: "bottled-by",
							entities: [
								{
									properties: {},
									providerSlug: "distillery",
									externalId: `${input.opaque}-distillery`,
									name: `${input.label} provider distillery`,
								},
							],
						},
					],
				},
			},
		],
	});
	const importEntry = "backend/scripts/import.sandbox.ts";
	const manifest = testPluginManifest({
		pluginSlug: "whiskey",
		packageId: input.packageId,
		...(input.httpOrigins ? { httpOrigins: input.httpOrigins } : {}),
		// Test support installs system plugins with this manifest as is; a private install derives
		// these entries from the definitions instead.
		workflows: [
			{ slug: "import", scriptSlug: "import" },
			{ slug: "kernel-write", scriptSlug: "kernel-write" },
		],
		userBootstrap:
			input.bootstrap === false
				? []
				: [
						{
							slug: "bootstrap",
							scriptSlug: "bootstrap",
							description: "Initialize private bottles",
						},
					],
		savedViews: [
			{
				icon: "wine",
				sortOrder: 0,
				settings: {},
				slug: "all-bottles",
				name: manifestText("All bottles"),
				renderer: { kind: "plugin", exportName: "home" },
				dataSources: namespaceBottlesRecipe({ reference: { kind: "self" } }).document,
			},
		],
		providers: [
			{
				slug: "catalog",
				name: manifestText("Catalog"),
				rootEntitySchemaSlug: "bottle",
				information: { source: "offline" },
			},
			{
				slug: "distillery",
				name: manifestText("Distillery"),
				rootEntitySchemaSlug: "distillery",
				information: { source: "offline" },
			},
		],
		signalSchemas: [
			{
				slug: "tasted",
				catalogState: "active",
				name: manifestText("Tasted"),
				audiencePolicy: { kind: "actor" },
				notificationHookSlug: "formatter",
				propertiesSchema: {
					fields: {
						label: { type: "string", label: manifestText("Label"), description: "Exact emitter" },
					},
				},
			},
		],
		integrationProviders: [
			{
				lot: "push",
				slug: "import",
				name: manifestText("Import"),
				description: manifestText("Offline namespaced integration"),
				settingsSchema: {
					unknownKeys: "strict",
					fields: {
						marker: {
							type: "string",
							label: manifestText("Marker"),
							description: "Fixture marker",
						},
					},
				},
			},
		],
		relationshipSchemas: [
			{
				slug: "contains",
				name: manifestText("Contains"),
				sourceEntitySchemaSlug: "bottle",
				propertiesSchema: { fields: {} },
				targetEntitySchemaSlug: input.uniqueSchema,
			},
			{
				slug: "bottled-by",
				name: manifestText("Bottled by"),
				sourceEntitySchemaSlug: "bottle",
				propertiesSchema: { fields: {} },
				targetEntitySchemaSlug: "distillery",
			},
		],
		configSchema: {
			unknownKeys: "strict",
			fields: {
				writerMarker: {
					type: "string",
					label: manifestText("Writer marker"),
					description: "Exact retained configuration marker",
				},
				checkpointUrl: {
					type: "string",
					format: { kind: "server-url" },
					label: manifestText("Checkpoint"),
					description: "Hermetic kernel child admission checkpoint",
				},
				bootstrapGateUrl: {
					type: "string",
					format: { kind: "server-url" },
					label: manifestText("Bootstrap gate"),
					description: "Hermetic installation admission checkpoint",
				},
			},
		},
		importSources: [
			{
				slug: "kernel-write",
				workflowSlug: "kernel-write",
				name: manifestText("Kernel writes"),
				description: manifestText("Restricted kernel import children"),
				inputSchema: {
					unknownKeys: "strict",
					fields: {
						ownEntityId: {
							type: "string",
							validation: { required: true },
							label: manifestText("Own entity"),
							description: "Own existing bottle",
						},
						foreignEntityId: {
							type: "string",
							validation: { required: true },
							label: manifestText("Foreign entity"),
							description: "Foreign existing bottle",
						},
					},
				},
			},
			{
				slug: "import",
				workflowSlug: "import",
				name: manifestText("Import"),
				description: manifestText("Offline import"),
				inputSchema: { fields: {}, unknownKeys: "strict" },
			},
		],
		hooks: [
			{
				position: 0,
				slug: "policy",
				stage: "before",
				scriptSlug: "policy",
				name: "Whiskey policy",
				targets: [
					{
						resource: "event",
						operation: "create",
						owner: { kind: "self" },
						eventSchemaSlug: "tasted",
						entitySchemaSlug: "bottle",
					},
				],
			},
			{
				slug: "after",
				stage: "after",
				scriptSlug: "after",
				name: "Whiskey after hook",
				targets: [
					{
						resource: "event",
						operation: "create",
						owner: { kind: "self" },
						eventSchemaSlug: "tasted",
						entitySchemaSlug: "bottle",
					},
				],
			},
			{
				stage: "after",
				slug: "formatter",
				scriptSlug: "formatter",
				name: "Whiskey formatter",
				targets: [
					{
						operation: "emit",
						resource: "signal",
						owner: { kind: "self" },
						signalSchemaSlug: "tasted",
					},
				],
			},
		],
		operations: [
			{
				auth: "integration",
				title: "Fixture operation",
				slug: "inspect-integration",
				scriptSlug: "inspect-integration",
				hints: { idempotent: true, destructive: false },
				description: "Inspect an exact integration installation",
				input: {
					type: "object",
					additionalProperties: false,
					required: ["integrationId"],
					properties: { integrationId: { type: "string" } },
				},
				output: {
					type: "object",
					additionalProperties: false,
					required: ["integrationId", "label"],
					properties: { label: { type: "string" }, integrationId: { type: "string" } },
				},
			},
			{
				output: {},
				auth: "user",
				slug: "retained-writer",
				demoAccess: "protected",
				title: "Retained writer",
				scriptSlug: "retained-writer",
				hints: { idempotent: false, destructive: false },
				description: "Write a bottle once its gate opens",
				input: {
					type: "object",
					required: ["gateUrl"],
					additionalProperties: false,
					properties: { gateUrl: { type: "string" } },
				},
			},
			{
				output: {},
				auth: "user",
				slug: "inspect",
				scriptSlug: "inspect",
				demoAccess: "allowed",
				title: "Fixture operation",
				description: "Inspect exact namespace",
				hints: { idempotent: false, destructive: false },
				input: {
					required: [],
					type: "object",
					additionalProperties: false,
					properties: {
						kernelInput: {},
						action: { type: "string" },
						eventId: { type: "string" },
						entityId: { type: "string" },
						externalId: { type: "string" },
						targetEntityId: { type: "string" },
					},
				},
			},
		],
		...(input.dependency
			? { dependencies: { whiskey: { scope: "user" as const, packageId: input.dependency } } }
			: {}),
		clientDefinition: {
			homeView: "all-bottles",
			routes: { "/": "home" },
			exports: {
				catalog: {
					kind: "component",
					entry: "client/entries/catalog.tsx",
					automaticEntityPresentations: false,
				},
				home: {
					kind: "page",
					settingsSchema: { fields: {} },
					entry: "client/entries/home.tsx",
					automaticEntityPresentations: false,
				},
			},
		},
		entitySchemas: [
			{
				icon: "wine",
				slug: "bottle",
				name: manifestText("Bottle"),
				eventSchemas: [
					{
						slug: "tasted",
						name: manifestText("Tasted"),
						propertiesSchema: {
							fields: {
								note: { type: "string", label: manifestText("Note"), description: "Tasting note" },
							},
						},
					},
				],
				propertiesSchema: {
					unknownKeys: "strict",
					fields: {
						opaque: {
							type: "string",
							label: manifestText("Opaque value"),
							description: "An uninterpreted string",
						},
						strength: {
							validation: { required: true },
							label: manifestText("Strength"),
							description: "Package-specific strength representation",
							type: typeof input.strength === "string" ? "string" : "integer",
						},
						...(input.revision === 2
							? {
									finish: {
										type: "string" as const,
										label: manifestText("Finish"),
										description: "Optional additive property",
									},
								}
							: {}),
					},
				},
			},
			...["distillery", input.uniqueSchema].map((slug) => ({
				slug,
				icon: "wine",
				eventSchemas: [],
				name: manifestText(slug),
				propertiesSchema: { fields: {}, unknownKeys: "strict" as const },
			})),
		],
		scripts: [
			{
				capabilities: [],
				kind: "operation",
				slug: "kernel-write-chunks",
				requiredPluginConfigKeys: [],
				name: "Whiskey kernel writes",
				entry: "backend/scripts/kernel-write-chunks.sandbox.ts",
			},
			{
				kind: "workflow",
				capabilities: [],
				slug: "kernel-write",
				requiredPluginConfigKeys: [],
				name: "Whiskey kernel write workflow",
				entry: "backend/scripts/kernel-write-workflow.sandbox.ts",
			},
			{
				capabilities: [],
				kind: "operation",
				name: "Whiskey integration",
				slug: "inspect-integration",
				requiredPluginConfigKeys: [],
				entry: "backend/scripts/integration.sandbox.ts",
			},
			{
				capabilities: [],
				kind: "operation",
				slug: "checkpoint",
				name: "Whiskey checkpoint",
				requiredPluginConfigKeys: [],
				entry: "backend/scripts/checkpoint.sandbox.ts",
			},
			{
				entry,
				slug: "inspect",
				capabilities: [],
				kind: "operation",
				name: "Whiskey operation",
				requiredPluginConfigKeys: [],
			},
			{
				capabilities: [],
				kind: "operation",
				slug: "bootstrap",
				entry: bootstrapEntry,
				name: "Whiskey bootstrap",
				requiredPluginConfigKeys: [],
			},
			{ ...providerSandboxScript(catalogSource), entry: providerEntry },
			{ ...providerSandboxScript(distillerySource), entry: distilleryEntry },
			{
				slug: "import",
				kind: "workflow",
				capabilities: [],
				entry: importEntry,
				name: "Whiskey import",
				requiredPluginConfigKeys: [],
			},
			{
				slug: "retained",
				capabilities: [],
				kind: "operation",
				requiredPluginConfigKeys: [],
				name: "Retained Whiskey script",
				entry: "backend/scripts/retained.sandbox.ts",
			},
			{
				capabilities: [],
				kind: "operation",
				slug: "retained-writer",
				requiredPluginConfigKeys: [],
				name: "Retained Whiskey writer",
				entry: "backend/scripts/retained-writer.sandbox.ts",
			},
			{
				slug: "policy",
				capabilities: [],
				kind: "automation",
				name: "Whiskey policy",
				automationType: "policy",
				requiredPluginConfigKeys: [],
				entry: "backend/automations/policy.sandbox.ts",
				inputProjection: { event: { properties: ["note"] } },
			},
			{
				slug: "after",
				capabilities: [],
				kind: "automation",
				name: "Whiskey after hook",
				automationType: "automation",
				requiredPluginConfigKeys: [],
				entry: "backend/automations/after.sandbox.ts",
				inputProjection: { event: { properties: ["note"], compareProperties: [] } },
			},
			{
				capabilities: [],
				slug: "formatter",
				kind: "automation",
				name: "Whiskey formatter",
				automationType: "automation",
				requiredPluginConfigKeys: [],
				entry: "backend/automations/formatter.sandbox.ts",
				inputProjection: { signal: { properties: ["label"] } },
			},
		],
	});
	const packageManifest = {
		...manifest,
		metadata: { ...manifest.metadata, version: "1.0.0", name: manifestText("Whiskey") },
	};
	return {
		manifest: packageManifest,
		catalogs: {
			en: {
				...manifestCatalogs(packageManifest, manifestEnglish).en,
				"e2e.tasting": [{ type: 0, value: `${input.label} tasting` }],
			},
		},
		files: encodePluginSourceFiles({
			[importEntry]: importSource,
			[providerEntry]: catalogSource,
			[distilleryEntry]: distillerySource,
			[entry]: operationSource(input.label),
			"shared/query-recipes.ts": clientRecipeSource,
			"backend/scripts/checkpoint.sandbox.ts": checkpointSource,
			"backend/automations/formatter.sandbox.ts": formatterSource,
			"backend/automations/after.sandbox.ts": afterSource(input.label),
			"backend/automations/policy.sandbox.ts": policySource(input.label),
			"backend/scripts/retained.sandbox.ts": retainedSource(input.label),
			"backend/scripts/integration.sandbox.ts": integrationSource(input.label),
			"client/entries/home.tsx": 'export { Home as default } from "./catalog";',
			"backend/scripts/kernel-write-workflow.sandbox.ts": kernelWriteWorkflowSource,
			"backend/scripts/retained-writer.sandbox.ts": retainedWriterSource(
				input.label,
				input.strength,
			),
			"backend/scripts/kernel-write-chunks.sandbox.ts": kernelWriteChunksSource(
				input.label,
				input.strength,
			),
			"client/entries/catalog.tsx": clientSource(
				input.label,
				input.packageId,
				input.dependency !== undefined,
			),
			[bootstrapEntry]: bootstrapSource(
				input.revision === 2 ? "A1" : input.label,
				input.strength,
				input.opaque,
			),
		}),
	};
};

export const pluginNamespacePackages = (
	options: { readonly compose?: boolean; readonly httpOrigins?: ReadonlyArray<string> } = {},
) => {
	const aId = testPluginPackageId();
	const bId = testPluginPackageId();
	const externalId = `namespace-${crypto.randomUUID()}`;
	const commonA = {
		packageId: aId,
		strength: "forty",
		opaque: externalId,
		uniqueSchema: "cask",
		...(options.httpOrigins ? { httpOrigins: options.httpOrigins } : {}),
		...(options.compose ? { dependency: bId } : {}),
	};
	return {
		externalId,
		a: namespacePackage({ ...commonA, label: "A1" }),
		a2: namespacePackage({ ...commonA, label: "A2", revision: 2 }),
		b: namespacePackage({
			label: "B1",
			strength: 40,
			packageId: bId,
			opaque: externalId,
			uniqueSchema: "barrel",
		}),
		contributor: namespacePackage({
			dependency: aId,
			strength: "forty",
			opaque: externalId,
			label: "Contributor",
			uniqueSchema: "warehouse",
			packageId: testPluginPackageId(),
		}),
		claim: namespacePackage({
			packageId: aId,
			label: "Claim",
			...(options.httpOrigins ? { httpOrigins: options.httpOrigins } : {}),
			bootstrap: false,
			strength: "forty",
			opaque: externalId,
			uniqueSchema: "cask",
		}),
	};
};

export const namespaceInstallation = (client: Client, targetPluginId: PluginId) =>
	pollUntil(
		`namespace installation '${targetPluginId}'`,
		listNamespaceInstallations(client).pipe(
			Effect.map((installations) => {
				const found = installations.find(
					(installation) => installation.pluginId === targetPluginId,
				);
				return found && found.health !== "installing" ? found : null;
			}),
		),
	);

export const installNamespacePackage = (
	client: Client,
	pluginPackage: PluginPackageInput,
	config: ContractPayload<"plugins", "install">["config"] = {},
) =>
	Effect.gen(function* () {
		const installed = yield* installPrivatePluginPackage({ client, config, pluginPackage });
		const installation = yield* namespaceInstallation(client, installed.pluginId);
		return { ...installed, installation, pluginPackage };
	});

export const invokeNamespaceOperation = (
	client: Client,
	targetPackageId: PluginPackageId,
	payload: NamespaceInvocation["payload"] = {},
	contentHash?: string,
) =>
	client.call((contract) =>
		contract.plugins.invoke({
			payload: { payload, ...(contentHash ? { contentHash } : {}) },
			params: { ...pluginPackageSegments(targetPackageId), operationSlug: "inspect" },
		}),
	);

/** Invokes the retained writer, which waits for `gateUrl` before returning a bottle to write. */
export const invokeRetainedWriter = (
	client: Client,
	targetPackageId: PluginPackageId,
	gateUrl: string,
) =>
	client.call((contract) =>
		contract.plugins.invoke({
			payload: { payload: { gateUrl } },
			params: { ...pluginPackageSegments(targetPackageId), operationSlug: "retained-writer" },
		}),
	);

export const updateNamespacePackage = (
	client: Client,
	installed: Pick<NamespaceInstallResult, "id"> & {
		readonly installation: { readonly contentHash: string };
	},
	pluginPackage: PluginPackageInput | PluginSourcePackage,
	config?: ContractPayload<"plugins", "update">["config"],
) =>
	Effect.gen(function* () {
		const uploadToken = yield* uploadPrivatePluginPackage(client, pluginPackage);
		return yield* client.call((contract) =>
			approvedPackageUpdate(contract, {
				params: { installationId: installed.id },
				payload: {
					uploadToken,
					contentHash: installed.installation.contentHash,
					...(config === undefined ? {} : { config }),
				},
			}),
		);
	});
