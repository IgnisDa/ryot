import { BunRuntime, BunServices } from "@effect/platform-bun";
import type { GraphqlQuery } from "@ryot-io/plugin-backend-sdk/graphql";
import {
	graphqlIntrospectionRequestBody,
	printGraphqlQuerySchema,
} from "@ryot-io/plugin-backend-sdk/graphql-schema";
import { Config, Effect, FileSystem, Layer, Redacted } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import { anilistQueries } from "../backend/lib/vendors/anilist";
import { hardcoverQueries } from "../backend/lib/vendors/hardcover";

type GraphqlService = {
	readonly url: string;
	readonly name: string;
	readonly headers: Readonly<Record<string, string>>;
	readonly queries: ReadonlyArray<GraphqlQuery<unknown, unknown>>;
};

const refresh = Effect.fn("refreshGraphqlSchema")(function* (service: GraphqlService) {
	const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
	const response = yield* client.execute(
		HttpClientRequest.post(service.url).pipe(
			HttpClientRequest.setHeaders(service.headers),
			HttpClientRequest.bodyText(graphqlIntrospectionRequestBody, "application/json"),
		),
	);
	const sdl = yield* printGraphqlQuerySchema(yield* response.text, service.queries);
	yield* (yield* FileSystem.FileSystem).writeFileString(
		new URL(`../backend/lib/vendors/${service.name}.graphql`, import.meta.url).pathname,
		sdl,
	);
});

const program = Effect.gen(function* () {
	const hardcoverApiKey = yield* Config.Redacted("HARDCOVER_API_KEY");
	const services: ReadonlyArray<GraphqlService> = [
		{
			headers: {},
			name: "anilist",
			url: "https://graphql.anilist.co",
			queries: Object.values(anilistQueries),
		},
		{
			name: "hardcover",
			queries: Object.values(hardcoverQueries),
			url: "https://api.hardcover.app/v1/graphql",
			headers: { Authorization: Redacted.value(hardcoverApiKey) },
		},
	];
	yield* Effect.forEach(services, refresh);
});

BunRuntime.runMain(
	program.pipe(Effect.provide(Layer.mergeAll(FetchHttpClient.layer, BunServices.layer))),
);
