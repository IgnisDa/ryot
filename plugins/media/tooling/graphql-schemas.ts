import { BunRuntime, BunServices } from "@effect/platform-bun";
import {
	graphqlIntrospectionRequestBody,
	printGraphqlQuerySchema,
} from "@ryot-io/plugin-backend-sdk/graphql-schema";
import { Config, Effect, FileSystem, Layer, Redacted } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

type GraphqlService = {
	readonly url: string;
	readonly name: string;
	readonly headers: Readonly<Record<string, string>>;
};

const refresh = Effect.fn("refreshGraphqlSchema")(function* (service: GraphqlService) {
	const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
	const response = yield* client.execute(
		HttpClientRequest.post(service.url).pipe(
			HttpClientRequest.setHeaders(service.headers),
			HttpClientRequest.bodyText(graphqlIntrospectionRequestBody, "application/json"),
		),
	);
	const sdl = yield* printGraphqlQuerySchema(yield* response.text);
	yield* (yield* FileSystem.FileSystem).writeFileString(
		new URL(`../backend/lib/vendors/${service.name}.graphql`, import.meta.url).pathname,
		sdl,
	);
});

const program = Effect.gen(function* () {
	const hardcoverApiKey = yield* Config.Redacted("HARDCOVER_API_KEY");
	const services: ReadonlyArray<GraphqlService> = [
		{ headers: {}, name: "anilist", url: "https://graphql.anilist.co" },
		{
			name: "hardcover",
			url: "https://api.hardcover.app/v1/graphql",
			headers: { Authorization: Redacted.value(hardcoverApiKey) },
		},
	];
	yield* Effect.forEach(services, refresh);
});

BunRuntime.runMain(
	program.pipe(Effect.provide(Layer.mergeAll(FetchHttpClient.layer, BunServices.layer))),
);
