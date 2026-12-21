import { describe, expect } from "bun:test";

import { DbError } from "@ryot-io/contract/errors";
import {
	PluginConfigRevisionId,
	PluginId,
	PluginPackageId,
	PluginRevisionId,
	SandboxProviderId,
	SandboxScriptId,
	UserId,
} from "@ryot-io/contract/schema/brands";
import { fixtureManifest } from "@ryot-io/contract/testing";
import { makeUserSubject } from "@ryot-io/sandbox/host/run-input.test-support";
import { SANDBOX_LIMITS } from "@ryot-io/sandbox/protocol/limits";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Duration, Effect, Fiber, Layer, Ref, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";

import { ScriptPluginRevision } from "#modules/scripts/authorization/principal";
import {
	emptyScriptsDigest,
	makeUserRunInput,
} from "#modules/scripts/authorization/principal.test-support";
import { sandboxHttpRedirectClassifier } from "#modules/scripts/host/durable-dispatcher";
import { type EgressPolicy, withEgressPolicy } from "#platform/egress/http-client";
import { ServerRun } from "#platform/server-run";
import { TransientValues } from "#platform/transient-values";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import {
	makeRuntimeSandboxApiFunctions,
	SANDBOX_HTTP_REDIRECT_STOPPED_MESSAGE,
	type SandboxHttpClassify,
	type SandboxHttpPermit,
} from "./runtime-host-functions";

const publicEgressPolicy: EgressPolicy = {
	allowedNetworks: [],
	resolver: { resolve: () => Effect.succeed(["93.184.215.14"]) },
};

const followAll: SandboxHttpClassify = () => Effect.succeed("follow");

const permitAll = () => Effect.void;

const redirect = (status: number, location: string) =>
	new Response(null, { status, headers: { location } });

const hostWith = (
	client: HttpClient.HttpClient,
	classify: SandboxHttpClassify = followAll,
	permit: SandboxHttpPermit = permitAll,
) =>
	makeRuntimeSandboxApiFunctions(classify, permit).pipe(
		Effect.provideService(HttpClient.HttpClient, client),
	);

const input = makeUserRunInput();
const pluginInput = makeUserRunInput({
	principal: {
		pluginRevision: ScriptPluginRevision.make({
			ownerId: null,
			scope: "system",
			workflowScripts: {},
			configSchema: { fields: {} },
			userBootstrapScriptSlugs: [],
			id: PluginId.make("plugin-a"),
			scriptsDigest: emptyScriptsDigest,
			revisionId: PluginRevisionId.make("revision-1"),
			packageId: fixtureManifest().metadata.packageId,
			configRevisionId: PluginConfigRevisionId.make("config-1"),
		}),
	},
});

const runtimeHostLayer = Layer.mergeAll(
	TransientValues.layer,
	Layer.succeed(ServerRun, { id: "run-1" }),
	FetchHttpClient.layer,
).pipe(Layer.provideMerge(isolatedDatabaseLayer("runtime_host")));

describe("runtime sandbox host functions", () => {
	layer(runtimeHostLayer)((test) => {
		test.effect(
			"isolates disposable values by exact pins and keeps persistent keys across updates",
			() =>
				Effect.gen(function* () {
					const host = yield* makeRuntimeSandboxApiFunctions(followAll, permitAll);
					const revision = pluginInput.principal.pluginRevision;
					assert(revision);
					yield* host.setCachedValue(pluginInput, " value ", "original", 60);
					expect(yield* host.claimPersistentValue(pluginInput, "value", "persistent", 60)).toEqual({
						claimed: true,
					});
					const upgraded = {
						...pluginInput,
						principal: {
							...pluginInput.principal,
							scriptId: SandboxScriptId.make("new-script-row"),
							pluginRevision: yield* Schema.decodeEffect(ScriptPluginRevision)({
								...revision,
								revisionId: "revision-2",
								configRevisionId: "config-2",
							}),
						},
					};
					expect(yield* host.getCachedValue(upgraded, "value")).toBeNull();
					expect(yield* host.getPersistentValue(upgraded, "value")).toBe("persistent");
					const reconfigured = {
						...pluginInput,
						principal: {
							...pluginInput.principal,
							pluginRevision: yield* Schema.decodeEffect(ScriptPluginRevision)({
								...revision,
								configRevisionId: "config-2",
							}),
						},
					};
					expect(yield* host.getCachedValue(reconfigured, "value")).toBeNull();
					expect(yield* host.getCachedValue(pluginInput, "value")).toBe("original");
				}),
			testTimeout,
		);
		test.effect(
			"isolates equal local names, credential users, and tagged provider/script identities",
			() =>
				Effect.gen(function* () {
					const host = yield* makeRuntimeSandboxApiFunctions(followAll, permitAll);
					const revision = pluginInput.principal.pluginRevision;
					assert(revision);
					yield* host.setCachedValue(pluginInput, "name:with:separators", "owned", 60);
					yield* host.claimPersistentValue(pluginInput, "name:with:separators", "owned", 60);
					const sameName = {
						...pluginInput,
						principal: {
							...pluginInput.principal,
							pluginRevision: yield* Schema.decodeEffect(ScriptPluginRevision)({
								...revision,
								id: "plugin-b",
								packageId: fixtureManifest(PluginPackageId.make("test/runtime")).metadata.packageId,
							}),
						},
					};
					const otherUser = {
						...pluginInput,
						principal: {
							...pluginInput.principal,
							subject: makeUserSubject(UserId.make("other-user")),
						},
					};
					const provider = {
						...pluginInput,
						principal: {
							...pluginInput.principal,
							providerId: SandboxProviderId.make(pluginInput.principal.scriptSlug),
						},
					};
					for (const isolated of [sameName, otherUser, provider]) {
						expect(yield* host.getCachedValue(isolated, "name:with:separators")).toBeNull();
						expect(yield* host.getPersistentValue(isolated, "name:with:separators")).toBeNull();
					}
				}),
			testTimeout,
		);
	});
	layer(runtimeHostLayer)((test) => {
		test.effect(
			"reads persistent completion without claiming and retains its namespace across server runs",
			() =>
				Effect.gen(function* () {
					const host = yield* makeRuntimeSandboxApiFunctions(followAll, permitAll);
					expect(yield* host.getPersistentValue(input, "completion")).toBeNull();
					expect(yield* host.claimPersistentValue(input, "completion", true, 60)).toEqual({
						claimed: true,
					});
					const restarted = yield* makeRuntimeSandboxApiFunctions(followAll, permitAll).pipe(
						Effect.provideService(ServerRun, { id: "run-2" }),
					);
					expect(yield* restarted.getPersistentValue(input, "completion")).toBe(true);
					expect(
						yield* restarted.getPersistentValue(
							{ ...input, principal: { ...input.principal, scriptSlug: "other-script" } },
							"completion",
						),
					).toBeNull();
					expect(yield* host.claimPersistentValue(input, "completion", false, 60)).toEqual({
						value: true,
						claimed: false,
					});
				}),
			testTimeout,
		);
	});

	layer(runtimeHostLayer)((test) => {
		test.effect(
			"replays a durable persistent claim as the original successful claim",
			() =>
				Effect.gen(function* () {
					const host = yield* makeRuntimeSandboxApiFunctions(followAll, permitAll);
					const durableInput = {
						...input,
						executionId: "workflow-1-host-0",
						workflowExecutionId: "workflow-1",
					};

					expect(
						yield* host.claimPersistentValue(durableInput, "answer", { value: 42 }, 60),
					).toEqual({ claimed: true });
					expect(
						yield* host.claimPersistentValue(durableInput, "answer", { value: 42 }, 60),
					).toEqual({ claimed: true });
					expect(
						yield* host.claimPersistentValue(
							{
								...durableInput,
								executionId: "workflow-2-host-0",
								workflowExecutionId: "workflow-2",
							},
							"answer",
							{ value: 43 },
							60,
						),
					).toEqual({ claimed: false, value: { value: 42 } });
				}),
			testTimeout,
		);
	});

	layer(runtimeHostLayer)((test) => {
		// Port 1 refuses connections, so the request fails without reaching an application.
		test.effect(
			"marks a failed HTTP request as an uncertain external outcome",
			() =>
				Effect.gen(function* () {
					const host = yield* makeRuntimeSandboxApiFunctions(followAll, permitAll);
					const error = yield* host
						.httpCall(input, "POST", "http://127.0.0.1:1/")
						.pipe(Effect.flip);

					expect(error).toMatchObject({ data: { code: "external-uncertain" } });
				}),
			testTimeout,
		);
	});

	layer(runtimeHostLayer)((test) => {
		test.effect(
			"keeps an HTTP timeout readable and marks its external outcome uncertain",
			() =>
				Effect.gen(function* () {
					const host = yield* hostWith(HttpClient.make(() => Effect.never));
					const request = yield* host
						.httpCall(input, "GET", "https://provider.test/library/sections")
						.pipe(Effect.flip, Effect.forkChild);

					yield* TestClock.adjust(Duration.millis(SANDBOX_LIMITS.http.timeoutMs));

					expect(yield* Fiber.join(request)).toEqual({
						data: { code: "external-uncertain" },
						message: `httpCall timed out after ${SANDBOX_LIMITS.http.timeoutMs} ms`,
					});
				}),
			testTimeout,
		);
	});

	describe("sandbox HTTP redirects admit every matched hop", () => {
		type Sent = Readonly<{
			url: string;
			method: string;
			body: null | string;
			headers: Readonly<Record<string, string>>;
		}>;

		const redirecting = (routes: Readonly<Record<string, Response | (() => Response)>>) =>
			Effect.gen(function* () {
				const sent = yield* Ref.make<ReadonlyArray<Sent>>([]);
				const client = HttpClient.make((request, url) =>
					Effect.gen(function* () {
						yield* Ref.update(sent, (all) => [
							...all,
							{
								url: url.toString(),
								method: request.method,
								headers: { ...request.headers },
								body:
									request.body._tag === "Uint8Array"
										? new TextDecoder().decode(request.body.body)
										: null,
							},
						]);
						const route = routes[url.toString()];
						const response = typeof route === "function" ? route() : route;
						return HttpClientResponse.fromWeb(request, response ?? new Response("ok"));
					}),
				);
				return { client, sent: Ref.get(sent) };
			});

		layer(runtimeHostLayer)((test) => {
			test.effect(
				"rewrites a PUT after a relative 303 and preserves same-origin credentials",
				() =>
					Effect.gen(function* () {
						const { sent, client } = yield* redirecting({
							"https://a.test/see-other": redirect(303, "/other"),
						});
						const host = yield* hostWith(client);
						const headers = {
							Cookie: "c=1",
							"Content-Type": "text/plain",
							Authorization: "Bearer secret",
						};

						yield* host.httpCall(input, "PUT", "https://a.test/see-other", {
							headers,
							body: "payload",
						});

						const requests = yield* sent;
						expect(requests.map(({ url, method }) => `${method} ${url}`)).toEqual([
							"PUT https://a.test/see-other",
							"GET https://a.test/other",
						]);
						expect(requests[1]?.body).toBeNull();
						expect(requests[1]?.headers).toMatchObject({
							cookie: "c=1",
							authorization: "Bearer secret",
						});
						expect(requests[1]?.headers).not.toHaveProperty("content-type");
					}),
				testTimeout,
			);
		});

		layer(runtimeHostLayer)((test) => {
			test.effect(
				"checks every hop against the permit before requesting it",
				() =>
					Effect.gen(function* () {
						const { sent, client } = yield* redirecting({
							"https://open.test/start": redirect(307, "https://open.test/moved"),
							"https://open.test/moved": redirect(302, "https://cdn.test/data?token=t"),
						});
						const permitted: Array<string> = [];
						const host = yield* hostWith(client, followAll, (runInput, url) => {
							permitted.push(url);
							expect(runInput).toBe(input);
							return new URL(url).origin === "https://open.test"
								? Effect.void
								: Effect.fail({ message: "refused" });
						});

						const error = yield* host
							.httpCall(input, "POST", "https://open.test/start", { body: "payload" })
							.pipe(Effect.flip);

						expect(error).toEqual({ message: "refused" });
						expect(permitted).toEqual([
							"https://open.test/start",
							"https://open.test/moved",
							"https://cdn.test/data?token=t",
						]);
						expect((yield* sent).map(({ url }) => url)).toEqual([
							"https://open.test/start",
							"https://open.test/moved",
						]);
					}),
				testTimeout,
			);
		});

		layer(runtimeHostLayer)((test) => {
			test.effect(
				"does not count the permit's time against the request timeout",
				() =>
					Effect.gen(function* () {
						const { client } = yield* redirecting({});
						const host = yield* hostWith(client, followAll, () =>
							Effect.sleep(Duration.millis(SANDBOX_LIMITS.http.timeoutMs * 2)),
						);
						const request = yield* host
							.httpCall(input, "GET", "https://open.test/slow-permit")
							.pipe(Effect.forkChild);

						yield* TestClock.adjust(Duration.millis(SANDBOX_LIMITS.http.timeoutMs * 2));

						expect(yield* Fiber.join(request)).toMatchObject({ body: "ok", status: 200 });
					}),
				testTimeout,
			);
		});

		layer(runtimeHostLayer)((test) => {
			test.effect(
				"refuses a redirect to a non-HTTP location without requesting it",
				() =>
					Effect.gen(function* () {
						const { sent, client } = yield* redirecting({
							"https://open.test/start": redirect(302, "file:///etc/passwd"),
						});
						const host = yield* hostWith(withEgressPolicy(client, publicEgressPolicy));
						const error = yield* host
							.httpCall(input, "GET", "https://open.test/start")
							.pipe(Effect.flip);

						expect(error).toEqual({ message: "httpCall redirect location is not an HTTP(S) URL" });
						expect((yield* sent).map(({ url }) => url)).toEqual(["https://open.test/start"]);
					}),
				testTimeout,
			);
		});

		layer(runtimeHostLayer)((test) => {
			test.effect(
				"sends nothing to an inline redirect target whose policy lookup fails",
				() =>
					Effect.gen(function* () {
						const { sent, client } = yield* redirecting({
							"https://open.test/start": redirect(301, "https://provider.test./data"),
						});
						const host = yield* hostWith(
							client,
							sandboxHttpRedirectClassifier(() =>
								Effect.fail(new DbError({ message: "database unavailable" })),
							),
						);
						const error = yield* host
							.httpCall(input, "GET", "https://open.test/start")
							.pipe(Effect.flip);

						expect(error).toEqual({ message: SANDBOX_HTTP_REDIRECT_STOPPED_MESSAGE });
						expect((yield* sent).map(({ url }) => url)).toEqual(["https://open.test/start"]);
					}),
				testTimeout,
			);
		});
	});
});
