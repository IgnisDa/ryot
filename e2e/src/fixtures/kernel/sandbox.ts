import type { ContractPayload } from "@ryot-io/contract/client";
import { httpRequestOrigin } from "@ryot-io/contract/modules/plugins/http-origins";
import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import type { SandboxRunResult } from "@ryot-io/contract/modules/scripts/schemas";
import type { TestSupportEnqueueSandboxBody } from "@ryot-io/contract/modules/test-support/schemas";
import { UserId } from "@ryot-io/contract/schema/brands";
import { randomUuid } from "@ryot-io/testing/random";
import { Effect } from "effect";

import { assertCompleted, requirePresent } from "~/support/assertions";

import { type Client, createAuthenticatedClient } from "./auth";
import { getApiClient } from "./contract-client";
import { pollUntil } from "./polling";
import { httpCallFailureSandboxSource } from "./sandbox-source";
import { installTestPlugin, type TestPluginScript, uninstallTestPlugin } from "./test-plugin";

type SandboxResult = Exclude<SandboxRunResult, { status: "pending" }>;
type SandboxExecutionError = NonNullable<CompletedSandboxResult["error"]>;
type CompletedSandboxResult = Extract<SandboxResult, { status: "completed" }>;
type GenericTestPluginScript = Extract<TestPluginScript, { kind: "operation" }>;
type EnqueueSandboxBody = Omit<TestSupportEnqueueSandboxBody, "executingUserId">;
type InstallSandboxScriptInput = Pick<GenericTestPluginScript, "name" | "slug"> &
	Partial<Pick<GenericTestPluginScript, "capabilities" | "requiredPluginConfigKeys">> & {
		client: Client;
		source: string;
		pluginSlug?: string;
		scope?: "user" | "system";
		httpOrigins?: PluginManifest["httpOrigins"];
		configSchema?: PluginManifest["configSchema"];
		entitySchemas?: PluginManifest["entitySchemas"];
		config?: ContractPayload<"plugins", "install">["config"];
	};

const installSandboxScript = (input: InstallSandboxScriptInput) => {
	const common = {
		source: input.source,
		config: input.config,
		pluginSlug: input.pluginSlug,
		httpOrigins: input.httpOrigins,
		configSchema: input.configSchema,
		entitySchemas: input.entitySchemas,
		script: {
			name: input.name,
			slug: input.slug,
			kind: "operation" as const,
			capabilities: input.capabilities ?? [],
			requiredPluginConfigKeys: input.requiredPluginConfigKeys ?? [],
		},
	};
	return installTestPlugin(
		input.scope === "system"
			? { scope: "system", target: input.client.target, ...common }
			: { client: input.client, ...common },
	);
};

export const installSandboxScriptScoped = (input: Parameters<typeof installSandboxScript>[0]) =>
	Effect.acquireRelease(installSandboxScript(input), uninstallTestPlugin);

export const enqueueSandboxScript = (executingUserId: string, body: EnqueueSandboxBody) =>
	Effect.gen(function* () {
		const result = yield* getApiClient().adminCall((c) =>
			c.testSupport.enqueueSandbox({
				payload: { ...body, executingUserId: UserId.make(executingUserId) },
			}),
		);
		return {
			executionId: result.executionId,
			jobId: requirePresent(result.jobId, "Failed to enqueue sandbox script"),
		};
	});

export const pollSandboxResult = (executingUserId: string, jobId: string) =>
	pollUntil(
		`sandbox job '${jobId}'`,
		Effect.gen(function* () {
			const result = yield* getApiClient().adminCall((c) =>
				c.testSupport.getSandboxResult({
					params: { jobId },
					query: { executingUserId: UserId.make(executingUserId) },
				}),
			);
			return result.status !== "pending" ? result : null;
		}),
	);

export function requireCompletedSandboxValue(result: SandboxResult, label = "sandbox job") {
	assertCompleted(result, label);
	if (result.error) {
		throw new Error(`${label} execution failed: ${formatSandboxExecutionError(result.error)}`);
	}
	return result.value;
}

function formatSandboxExecutionError(error: SandboxExecutionError) {
	const location = error.line ? ` at ${error.line}${error.column ? `:${error.column}` : ""}` : "";
	return `[${error.phase}] ${error.message}${location}${error.stack ? `\n${error.stack}` : ""}`;
}

/** Runs a script that calls `url`, declaring it and `redirectedTo` so only the egress policy refuses. */
export const runSandboxHttpCall = (
	label: string,
	url: string,
	redirectedTo: ReadonlyArray<string> = [],
) =>
	Effect.gen(function* () {
		const { client, userId } = yield* createAuthenticatedClient();
		const slug = `${label}-${yield* randomUuid}`;
		const { scriptId } = yield* installSandboxScriptScoped({
			slug,
			client,
			name: label,
			capabilities: ["httpCall"],
			source: httpCallFailureSandboxSource({ url, slug, name: label }),
			httpOrigins: [
				...new Set(
					[url, ...redirectedTo].flatMap((target) => {
						const origin = httpRequestOrigin(target);
						return origin === null ? [] : [origin];
					}),
				),
			],
		});
		const { jobId } = yield* enqueueSandboxScript(userId, { scriptId, lane: "interactive" });
		return requireCompletedSandboxValue(yield* pollSandboxResult(userId, jobId));
	});
