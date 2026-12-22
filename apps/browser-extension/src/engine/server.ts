import { type ContractProgram, makeContractClient } from "@ryot-io/contract/client";
import type {
	BrowserConfiguration,
	RecognizedPage,
} from "@ryot-io/contract/modules/browser-sources/connection";
import type {
	BrowserObservation,
	BrowserPage,
} from "@ryot-io/contract/modules/browser-sources/schemas";
import {
	type ClientCompatibility,
	clientCompatibility,
	readServerCompatibility,
} from "@ryot-io/contract/modules/system/client-compatibility";
import type { IntegrationId } from "@ryot-io/contract/schema/brands";
import { isAuthenticationRequired } from "@ryot-io/instance-contract/admin-auth";
import { Context, Effect, Layer, Predicate, Schema } from "effect";
import { HttpClient } from "effect/http";

import { type ConnectionError, Connections } from "./connection";
import type { LocaleCatalogs } from "./state";

const REQUEST_TIMEOUT = "30 seconds";

/**
 * Why the server did not do something. `signed-out` and `unreachable` may pass; the others are its
 * final answer to this request.
 */
export class ServerError extends Schema.TaggedError<
	ServerError,
	{ readonly brand: unique symbol }
>()("ServerError", {
	reason: Schema.Literals([
		"blocked",
		"rejected",
		"signed-out",
		"unreachable",
		"recognition-failed",
		"unknown-integration",
	]),
}) {}

const reasons: Readonly<Record<string, ServerError["reason"]>> = {
	ExcludedSitesFull: "rejected",
	EntitlementRequired: "blocked",
	ImportConflictError: "rejected",
	IntegrationRequestError: "rejected",
	DemoOperationProtected: "signed-out",
	PageRecognitionFailed: "recognition-failed",
	IntegrationNotFoundError: "unknown-integration",
};

const serverError = (error: unknown) => {
	if (isAuthenticationRequired(error)) {
		return new ServerError({ reason: "signed-out" });
	}
	return new ServerError({
		reason:
			Predicate.hasProperty(error, "_tag") && typeof error._tag === "string"
				? (reasons[error._tag] ?? "unreachable")
				: "unreachable",
	});
};

const connectionError = (error: ConnectionError) =>
	new ServerError({ reason: error.reason === "signed-out" ? "signed-out" : "unreachable" });

export class RyotServer extends Context.Service<
	RyotServer,
	{
		readonly catalogs: Effect.Effect<LocaleCatalogs, ServerError>;
		readonly configuration: Effect.Effect<BrowserConfiguration, ServerError>;
		readonly compatibility: (origin: string) => Effect.Effect<ClientCompatibility, ServerError>;
		readonly recognize: (
			integrationId: IntegrationId,
			page: BrowserPage,
		) => Effect.Effect<RecognizedPage, ServerError>;
		readonly deliver: (
			integrationId: IntegrationId,
			key: string,
			observations: ReadonlyArray<BrowserObservation>,
		) => Effect.Effect<void, ServerError>;
		readonly excludeSite: (
			integrationId: IntegrationId,
			change: { readonly site: string; readonly excluded: boolean },
		) => Effect.Effect<ReadonlyArray<string>, ServerError>;
	}
>()("@ryot-io/browser-extension/engine/server/RyotServer") {
	static readonly layer = (release: string, locales: () => ReadonlyArray<string>) =>
		Layer.effect(
			RyotServer,
			Effect.gen(function* () {
				const connections = yield* Connections;
				const http = yield* HttpClient.HttpClient;
				const run = <A, E>(program: ContractProgram<A, E>) => {
					const attempt = (rejected?: string) =>
						Effect.gen(function* () {
							const { token, origin } = yield* connections
								.authorization(rejected)
								.pipe(Effect.mapError(connectionError));
							const result = yield* makeContractClient(`${origin}/api`, {
								authorization: `Bearer ${token}`,
							}).pipe(
								Effect.flatMap(program),
								Effect.provideService(HttpClient.HttpClient, http),
								Effect.timeout(REQUEST_TIMEOUT),
								Effect.mapError(serverError),
								Effect.result,
							);
							return { token, result };
						});
					return Effect.gen(function* () {
						const first = yield* attempt();
						if (first.result._tag === "Failure" && first.result.failure.reason === "signed-out") {
							return yield* Effect.fromResult((yield* attempt(first.token)).result);
						}
						return yield* Effect.fromResult(first.result);
					});
				};
				return {
					configuration: run((client) => client.browserSources.configuration()),
					recognize: (integrationId, page) =>
						run((client) =>
							client.browserSources.recognize({ payload: { page }, params: { integrationId } }),
						),
					excludeSite: (integrationId, payload) =>
						run((client) =>
							client.browserSources.excludeSite({ payload, params: { integrationId } }),
						).pipe(Effect.map(({ excludedSites }) => excludedSites)),
					deliver: (integrationId, key, observations) =>
						run((client) =>
							client.browserSources.deliver({
								params: { integrationId },
								payload: { observations },
								headers: { "idempotency-key": key },
							}),
						).pipe(Effect.asVoid),
					compatibility: (origin) =>
						readServerCompatibility(`${origin}/api`).pipe(
							Effect.provideService(HttpClient.HttpClient, http),
							Effect.timeout(REQUEST_TIMEOUT),
							Effect.mapBoth({
								onFailure: serverError,
								onSuccess: (server) => clientCompatibility(release, server),
							}),
						),
					catalogs: Effect.suspend(() =>
						Effect.forEach(
							locales(),
							(locale) =>
								run((client) => client.browserSources.messages({ params: { locale } })).pipe(
									Effect.map(({ catalogs }) => catalogs.map((entry) => ({ ...entry, locale }))),
								),
							{ concurrency: "unbounded" },
						),
					).pipe(Effect.map((catalogs) => catalogs.flat())),
				};
			}),
		);
}
