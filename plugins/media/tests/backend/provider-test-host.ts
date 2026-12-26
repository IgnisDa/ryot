import type { SandboxManifest, ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import {
	type ProviderOperation,
	providerOperationContracts,
	type ProviderOperationRun,
} from "@ryot-io/plugin-backend-sdk/provider";
import { defineSandboxTestHost, runSandboxTestScript } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect, type Schema } from "@ryot-io/plugin-kit/effect";
import type { JsonValue } from "@ryot-io/plugin-kit/schema";

type Contracts = typeof providerOperationContracts;
type Manifest = Extract<SandboxManifest, { kind: "provider" }>;
type Overrides = Parameters<typeof defineSandboxTestHost<Manifest>>[1];

export const testProviderExecution = { metadata: {}, sandboxScriptId: "script_test" };

export const runProviderTest = <const Operation extends ProviderOperation, Failure>(
	operation: Operation,
	run: ProviderOperationRun<Operation, Failure>,
	input: Schema.Codec.Encoded<Contracts[Operation]["input"]>,
	host: ScriptHost,
) => {
	const { output, input: inputSchema } = providerOperationContracts[operation];
	return runSandboxTestScript<
		Contracts[Operation]["input"],
		Contracts[Operation]["output"],
		ScriptHost,
		Failure
	>({ run, output, input: inputSchema }, input, host, testProviderExecution);
};

export const httpSuccess = (body: unknown, headers: Record<string, string> = {}) =>
	Effect.succeed({ headers, status: 200, body: JSON.stringify(body) });

export const httpTextOrJson = (body: unknown) =>
	typeof body === "string" ? Effect.succeed({ body, headers: {}, status: 200 }) : httpSuccess(body);

export const providerConfig =
	(value: string | ((key: string) => string)): NonNullable<Overrides["getPluginConfig"]> =>
	({ required: keys = [] }) =>
		Effect.succeed(
			Object.fromEntries(keys.map((key) => [key, typeof value === "string" ? value : value(key)])),
		);

export const providerCache = (value: JsonValue) => ({
	setCachedValue: () => Effect.succeed(null),
	getCachedValue: () => Effect.succeed(value),
});

export const makeProviderTestHost =
	(manifest: Manifest, defaults: Overrides = {}) =>
	(httpCall: ScriptHost["httpCall"], overrides: Overrides = {}) =>
		defineSandboxTestHost(manifest, { ...defaults, httpCall, ...overrides });

export const makeAnimeTestHost =
	(manifest: Manifest, defaults: Overrides = {}) =>
	(httpCall: ScriptHost["httpCall"], allowNsfw = false) =>
		defineSandboxTestHost(manifest, {
			...defaults,
			httpCall,
			getUserSettings: () => Effect.succeed({ allowNsfw }),
		});

export const makeMusicBrainzTestHost = (manifest: Manifest) => (route: (url: string) => unknown) =>
	defineSandboxTestHost(manifest, {
		httpCall: (_method, url) => {
			const body = route(url);
			return body === null ? Effect.fail({ message: "not found" }) : httpSuccess(body);
		},
	});

export const makeSpotifyTestHost =
	(manifest: Manifest) =>
	(
		routes: readonly { body: unknown; match: (url: string) => boolean }[],
		overrides: Overrides = {},
	) =>
		defineSandboxTestHost(manifest, {
			...providerCache("cached-token"),
			getPluginConfig: providerConfig((key) => (key.endsWith("Secret") ? "secret" : "id")),
			httpCall: (_method, url) => {
				const route = routes.find((candidate) => candidate.match(url));
				return route ? httpSuccess(route.body) : Effect.fail({ message: `no route: ${url}` });
			},
			...overrides,
		});

export const makeIgdbTestHost =
	(manifest: Manifest, cached = false) =>
	(overrides: Overrides) =>
		defineSandboxTestHost(manifest, {
			...providerCache(cached ? { clientId: "client-id", accessToken: "Bearer cached" } : null),
			httpCall: () => Effect.fail({ message: "no route" }),
			getPluginConfig: providerConfig((key) =>
				key === "twitchClientId" ? "client-id" : "client-secret",
			),
			...overrides,
		});
