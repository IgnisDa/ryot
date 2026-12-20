import type { ContractPathParams, ContractPayload } from "@ryot-io/contract/client";
import { PluginPackageId, pluginPackageSegments } from "@ryot-io/contract/schema/brands";
import { Effect } from "effect";

import { manifestText } from "~/fixtures/kernel/manifest-text";

import type { Client } from "./auth";
import type { PluginPackageInput, PluginSourcePackage } from "./compiled-package";
import { approvedInstall, approvedPackageUpdate } from "./plugin-approval";
import { listInstalledPlugins } from "./plugins";
import { pollUntil } from "./polling";
import { operationSandboxSource, pluginConfigOperationSandboxSource } from "./sandbox-source";
import { uploadPrivatePluginPackage } from "./temporary-archive";
import { testPluginManifest } from "./test-plugin";

export { uploadPrivatePluginPackage };

type UpdatePluginPayload = ContractPayload<"plugins", "update">;
type InstallPluginPayload = ContractPayload<"plugins", "install">;
type PrivatePluginManifest = ContractPayload<"testSupport", "installSystemPlugin">["manifest"];
const encoder = new TextEncoder();

type PrivatePluginPackage = PluginPackageInput & {
	readonly pluginSlug: string;
	readonly operationSlug: string;
};

type PrivatePluginPackageInput = {
	readonly transform?: string;
	readonly configKey?: string;
	readonly pluginSlug?: string;
	readonly operationSlug?: string;
	readonly savedViews?: PrivatePluginManifest["savedViews"];
	readonly httpOrigins?: PrivatePluginManifest["httpOrigins"];
	readonly dependencies?: PrivatePluginManifest["dependencies"];
	readonly configSchema?: PrivatePluginManifest["configSchema"];
	readonly packageId?: PrivatePluginManifest["metadata"]["packageId"];
};

/** A package ID for a push: system test plugins reserve the `test` publisher. */
export const pushedPluginPackageId = () => PluginPackageId.make(`pushed/${crypto.randomUUID()}`);

export const PRIVATE_PLUGIN_CONFIG_KEY = "greeting";

export const PRIVATE_PLUGIN_SECRET_KEY = "apiToken";

const privatePluginConfigSchema: PrivatePluginManifest["configSchema"] = {
	unknownKeys: "strict",
	fields: {
		[PRIVATE_PLUGIN_SECRET_KEY]: {
			secret: true,
			type: "string",
			label: manifestText("API token"),
			description: "Secret value that must never leave the api",
		},
		[PRIVATE_PLUGIN_CONFIG_KEY]: {
			type: "string",
			validation: { required: true },
			label: manifestText("Greeting"),
			description: "Value returned by the private plugin operation",
		},
	},
};

export const privatePluginPackage = (
	input: PrivatePluginPackageInput = {},
): PrivatePluginPackage => {
	const name = "E2E Private Operation";
	const entry = "backend/scripts/operation.sandbox.ts";
	const operationSlug = input.operationSlug ?? "read-config";
	const configKey = input.configKey ?? PRIVATE_PLUGIN_CONFIG_KEY;
	const pluginSlug = input.pluginSlug ?? `e2e-private-plugin-${crypto.randomUUID()}`;
	const manifest = testPluginManifest({
		pluginSlug,
		packageId: input.packageId,
		savedViews: input.savedViews,
		httpOrigins: input.httpOrigins,
		dependencies: input.dependencies,
		configSchema: input.configSchema ?? privatePluginConfigSchema,
		scripts: [
			{
				name,
				entry,
				kind: "operation",
				slug: operationSlug,
				capabilities: ["getPluginConfig"],
				requiredPluginConfigKeys: [configKey],
			},
		],
	});
	const source = pluginConfigOperationSandboxSource({
		name,
		configKey,
		slug: operationSlug,
		transform: input.transform,
		packageId: manifest.metadata.packageId,
		public: {
			auth: "user",
			demoAccess: "allowed",
			title: "Fixture operation",
			hints: { idempotent: true, destructive: false },
			description: "Returns a value derived from the caller's own plugin config",
		},
	});
	return { manifest, pluginSlug, operationSlug, files: { [entry]: encoder.encode(source) } };
};

export const settledPrivateInstallation = (
	client: Client,
	installationId: ContractPathParams<"plugins", "update">["installationId"],
) =>
	pollUntil(
		`plugin installation '${installationId}'`,
		listInstalledPlugins(client, { includeHidden: true }).pipe(
			Effect.map((installations) => {
				const installed = installations.find(
					(entry) => entry.installationId === installationId && entry.scope === "user",
				);
				return installed && installed.health !== "installing" ? installed : null;
			}),
		),
	);

export const installPrivatePluginPackage = (input: {
	readonly client: Client;
	readonly config: InstallPluginPayload["config"];
	readonly pluginPackage: PluginPackageInput | PluginSourcePackage;
}) =>
	Effect.gen(function* () {
		const uploadToken = yield* uploadPrivatePluginPackage(input.client, input.pluginPackage);
		return yield* input.client.call((c) =>
			approvedInstall(c, { uploadToken, config: input.config }),
		);
	});

export const installPrivatePlugin = (
	input: PrivatePluginPackageInput & {
		readonly client: Client;
		readonly config: InstallPluginPayload["config"];
	},
) =>
	Effect.gen(function* () {
		const plugin = privatePluginPackage(input);
		const installed = yield* installPrivatePluginPackage({
			client: input.client,
			config: input.config,
			pluginPackage: plugin,
		});
		const installation = yield* settledPrivateInstallation(input.client, installed.id);
		return {
			...plugin,
			installation,
			pluginId: installed.pluginId,
			installationId: installed.id,
			activationId: installed.activationId,
		};
	});

export const invokePrivatePluginOperation = (input: {
	readonly prefix: string;
	readonly client: Client;
	readonly contentHash?: string;
	readonly operationSlug: string;
	readonly packageId: PluginPackageId;
}) =>
	input.client.call((c) =>
		c.plugins.invoke({
			params: { ...pluginPackageSegments(input.packageId), operationSlug: input.operationSlug },
			payload: {
				payload: { prefix: input.prefix },
				...(input.contentHash === undefined ? {} : { contentHash: input.contentHash }),
			},
		}),
	);

export const updatePrivatePlugin = (input: {
	readonly client: Client;
	readonly expectedContentHash: string;
	readonly installationId: ContractPathParams<"plugins", "update">["installationId"];
	readonly payload: (PluginPackageInput | PluginSourcePackage) &
		Omit<UpdatePluginPayload, "uploadToken" | "contentHash">;
}) =>
	Effect.gen(function* () {
		const { config } = input.payload;
		const uploadToken = yield* uploadPrivatePluginPackage(input.client, input.payload);
		return yield* input.client.call((c) =>
			approvedPackageUpdate(c, {
				params: { installationId: input.installationId },
				payload: {
					uploadToken,
					contentHash: input.expectedContentHash,
					...(config === undefined ? {} : { config }),
				},
			}),
		);
	});

export const uninstallPrivatePlugin = (
	client: Client,
	installationId: ContractPathParams<"plugins", "uninstall">["installationId"],
	activationId: string,
) => client.call((c) => c.plugins.uninstall({ params: { activationId, installationId } }));

export const releasePrivatePlugin = (
	client: Client,
	installationId: ContractPathParams<"plugins", "uninstall">["installationId"],
) =>
	Effect.gen(function* () {
		const installation = (yield* listInstalledPlugins(client, { includeHidden: true })).find(
			(entry) => entry.installationId === installationId && entry.scope === "user",
		);
		if (!installation) {
			return;
		}
		yield* pollUntil(
			`uninstall of private plugin installation '${installationId}'`,
			uninstallPrivatePlugin(client, installation.installationId, installation.activationId).pipe(
				Effect.as(true),
				Effect.catchTag("PluginConflictError", (error) =>
					Effect.succeed(error.reason.code === "workflow-referenced" ? null : true),
				),
			),
		);
	}).pipe(Effect.asVoid, Effect.orDie);

export const installEchoOperationPlugin = (client: Client) => {
	const pluginSlug = `e2e-operations-${crypto.randomUUID()}`;
	const entry = "backend/scripts/operation.sandbox.ts";
	const manifest = testPluginManifest({
		pluginSlug,
		configSchema: { fields: {}, unknownKeys: "strict" },
		scripts: [
			{
				entry,
				slug: "echo",
				capabilities: [],
				kind: "operation",
				name: "E2E Echo Operation",
				requiredPluginConfigKeys: [],
			},
		],
	});
	return Effect.acquireRelease(
		Effect.gen(function* () {
			const installed = yield* installPrivatePluginPackage({
				client,
				config: {},
				pluginPackage: {
					manifest,
					files: {
						[entry]: encoder.encode(
							operationSandboxSource({
								slug: "echo",
								name: "E2E Echo Operation",
								packageId: manifest.metadata.packageId,
								public: {
									auth: "user",
									demoAccess: "allowed",
									title: "Fixture operation",
									description: "Uppercases every requested title",
									hints: { idempotent: true, destructive: false },
								},
							}),
						),
					},
				},
			});
			yield* settledPrivateInstallation(client, installed.id);
			return { pluginSlug, installationId: installed.id, packageId: manifest.metadata.packageId };
		}),
		({ installationId }) => releasePrivatePlugin(client, installationId),
	);
};
