import type { ContractPayload, ContractSuccess } from "@ryot-io/contract/client";
import type { PluginIdentityReference } from "@ryot-io/contract/modules/plugins/references";
import { PluginInstallationHealth } from "@ryot-io/contract/modules/plugins/schemas";
import { PluginId, PluginPackageId } from "@ryot-io/contract/schema/brands";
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
import { Effect, Result, Schema } from "effect";

import { manifestEnglish, manifestText } from "~/fixtures/kernel/manifest-text";

import type { Client } from "./auth";
import type { PluginPackageInput, PluginSourcePackage } from "./compiled-package";
import { approvedPackageUpdate } from "./plugin-approval";
import { pollUntil } from "./polling";
import { installPrivatePluginPackage } from "./private-plugin";
import { executeRyotQLRecipe } from "./ryotql";
import { uploadPrivatePluginPackage } from "./temporary-archive";
import { encodePluginSourceFiles, testPluginManifest, testPluginPackageId } from "./test-plugin";

type NamespaceInstallResult = Extract<
	ContractSuccess<"plugins", "install">,
	{ readonly status: "active" }
>;

const entity = table("entity", "namespaceEntity");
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

const namespaceBottlesRecipe = (input: { readonly reference: PluginIdentityReference }) => {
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

const sharedOperationSource = (packageId: PluginPackageId) => `
import { Schema } from "@ryot-io/plugin-kit/effect";
import { defineOperationContract } from "@ryot-io/plugin-kit/operations";
import { PluginPackageId } from "@ryot-io/plugin-kit/schema";
export const inspectContract = defineOperationContract({
  input: Schema.Struct({}),
  output: Schema.Unknown,
  operationSlug: "inspect",
  packageId: PluginPackageId.make(${JSON.stringify(packageId)}),
});
`;

const operationSource = (label: string) => `
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { inspectContract } from "../../shared/operation-contracts";
export default defineOperation({
  name: "Whiskey operation",
  contract: inspectContract,
  public: { demoAccess: "allowed", title: "Fixture operation", description: "Inspect exact namespace", hints: { idempotent: false, destructive: false } },
  run: () => Effect.succeed({ output: { label: ${JSON.stringify(label)} } }),
});
`;

const bootstrapSource = (label: string, strength: string | number, opaque: string) => `
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
export default defineOperation({
  name: "Whiskey bootstrap",
  slug: "bootstrap", input: Schema.Struct({}), output: Schema.Null,
  run: () => Effect.succeed({
    output: null,
    changes: { entities: { ensures: [
      { name: ${JSON.stringify(`${label} bottle`)}, entitySchemaSlug: "bottle", properties: { strength: ${JSON.stringify(strength)}, opaque: ${JSON.stringify(opaque)} } },
      { name: ${JSON.stringify(`${label} distillery`)}, entitySchemaSlug: "distillery", properties: {} },
    ] } },
  }),
});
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
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { createRyotMutation, createRyotQuery, usePluginIdentity, useDeviceStorage, useRyotMutation, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { RyotClientError } from "@ryot-io/plugin-client-sdk";
import { PluginScreenFrame } from "@ryot-io/plugin-client-sdk/screen";
import { PluginPackageId, type PluginIdentityReference } from "@ryot-io/plugin-kit/schema";
import { inspectContract } from "../../shared/operation-contracts";
import { contributorBottlesRecipe } from "../../shared/query-recipes";
${contributor ? 'import Contributor from "@ryot-io/plugins/whiskey/catalog";' : ""}
const invoke = createRyotMutation<void, { label: string }>(({ client }) =>
  client.operations.invoke({ contract: inspectContract, input: {} }).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.Struct({ label: Schema.String }))),
    Effect.catchTag("SchemaError", () => Effect.fail(new RyotClientError({ reason: "malformed-result" }))),
  ),
);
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
    <button disabled={storage.status !== "ready"} onClick={() => { if (storage.status === "ready") storage.set(${JSON.stringify(label)}); }}>Store ${label}</button>
    <button onClick={() => operation.mutate(undefined)}>Invoke ${label}</button>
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
	readonly strength: string | number;
	readonly packageId: PluginPackageId;
	readonly dependency?: PluginPackageId;
	readonly httpOrigins?: ReadonlyArray<string>;
}): PluginPackageInput => {
	const entry = "backend/scripts/inspect.sandbox.ts";
	const bootstrapEntry = "backend/scripts/bootstrap.sandbox.ts";
	const manifest = testPluginManifest({
		pluginSlug: "whiskey",
		packageId: input.packageId,
		...(input.httpOrigins ? { httpOrigins: input.httpOrigins } : {}),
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
		operations: [
			{
				output: {},
				slug: "inspect",
				scriptSlug: "inspect",
				demoAccess: "allowed",
				title: "Fixture operation",
				description: "Inspect exact namespace",
				hints: { idempotent: false, destructive: false },
				input: { required: [], properties: {}, type: "object", additionalProperties: false },
			},
		],
		...(input.dependency
			? { dependencies: { whiskey: { scope: "user" as const, packageId: input.dependency } } }
			: {}),
		scripts: [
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
		],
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
				eventSchemas: [],
				name: manifestText("Bottle"),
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
			{
				icon: "wine",
				eventSchemas: [],
				slug: "distillery",
				name: manifestText("distillery"),
				propertiesSchema: { fields: {}, unknownKeys: "strict" },
			},
		],
	});
	const packageManifest = {
		...manifest,
		metadata: { ...manifest.metadata, version: "1.0.0", name: manifestText("Whiskey") },
	};
	return {
		manifest: packageManifest,
		catalogs: manifestCatalogs(packageManifest, manifestEnglish),
		files: encodePluginSourceFiles({
			[entry]: operationSource(input.label),
			"shared/query-recipes.ts": clientRecipeSource,
			"shared/operation-contracts.ts": sharedOperationSource(input.packageId),
			"client/entries/home.tsx": 'export { Home as default } from "./catalog";',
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
		...(options.httpOrigins ? { httpOrigins: options.httpOrigins } : {}),
		...(options.compose ? { dependency: bId } : {}),
	};
	return {
		externalId,
		a: namespacePackage({ ...commonA, label: "A1" }),
		a2: namespacePackage({ ...commonA, label: "A2", revision: 2 }),
		b: namespacePackage({ label: "B1", strength: 40, packageId: bId, opaque: externalId }),
		contributor: namespacePackage({
			dependency: aId,
			strength: "forty",
			opaque: externalId,
			label: "Contributor",
			packageId: testPluginPackageId(),
		}),
		claim: namespacePackage({
			packageId: aId,
			label: "Claim",
			...(options.httpOrigins ? { httpOrigins: options.httpOrigins } : {}),
			bootstrap: false,
			strength: "forty",
			opaque: externalId,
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
