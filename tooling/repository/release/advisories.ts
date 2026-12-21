import { formatVersion, parseVersion } from "@ryot-io/contract/modules/system/version";
import { parseRelease, repositoryUrl } from "@ryot-io/release-notes/release";
import { Effect, Result, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import { readTexts, sourceFiles, sourcePaths } from "./repository.js";

const [tag = ""] = Bun.argv.slice(2);
const version = parseVersion(tag);
if (!tag.startsWith("v") || version === undefined || version.prerelease !== undefined) {
	throw new Error("Usage: bun tooling/repository/release/advisories.ts v<major>.<minor>.<patch>");
}
const released = formatVersion(version);
const paths = sourcePaths(`releases/${released}/*`);
const release = parseRelease(sourceFiles(paths, await readTexts(paths)));
if (Result.isFailure(release)) {
	throw new Error(release.failure.join("\n"));
}

const Advisory = Schema.Struct({
	state: Schema.String,
	vulnerabilities: Schema.NullOr(
		Schema.Array(
			Schema.Struct({
				package: Schema.Unknown,
				patched_versions: Schema.NullOr(Schema.String),
				vulnerable_version_range: Schema.NullOr(Schema.String),
				vulnerable_functions: Schema.NullOr(Schema.Array(Schema.String)),
			}),
		),
	),
});

const advisoryRequest = (token: string, id: string) =>
	HttpClientRequest.bearerToken(token)(
		HttpClientRequest.setHeaders({
			"x-github-api-version": "2022-11-28",
			accept: "application/vnd.github+json",
		})(
			HttpClientRequest.make("GET")(
				`${repositoryUrl.replace("https://github.com/", "https://api.github.com/repos/")}/security-advisories/${id}`,
			),
		),
	);

const filled = (value: null | string, fallback: string) =>
	value === null || value.trim() === "" ? fallback : value;

const publish = Effect.fn("publish")(function* (token: string, id: string) {
	const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
	const request = advisoryRequest(token, id);
	const update = (body: Record<string, unknown>) =>
		client.execute(
			HttpClientRequest.bodyJsonUnsafe(body)(HttpClientRequest.setMethod("PATCH")(request)),
		);
	const advisory = yield* Effect.flatMap(
		client.execute(request),
		HttpClientResponse.schemaBodyJson(Advisory),
	);
	if (advisory.state === "published") {
		yield* Effect.log(
			`${id} is already published; edit its versions by hand if ${released} fixes it on another line.`,
		);
		return;
	}
	const vulnerabilities = advisory.vulnerabilities ?? [];
	const affected =
		vulnerabilities.length > 0
			? vulnerabilities
			: [
					{
						patched_versions: null,
						vulnerable_functions: [],
						vulnerable_version_range: null,
						package: { name: "ryot", ecosystem: "other" },
					},
				];
	yield* update({
		vulnerabilities: affected.map((vulnerability) => ({
			package: vulnerability.package,
			vulnerable_functions: vulnerability.vulnerable_functions ?? [],
			patched_versions: filled(vulnerability.patched_versions, released),
			vulnerable_version_range: filled(vulnerability.vulnerable_version_range, `< ${released}`),
		})),
	});
	yield* update({ state: "published" });
	yield* Effect.log(`Published ${id} as fixed in ${released}.`);
});

const advisories = release.success.fragments.flatMap(({ advisory }) =>
	advisory === undefined ? [] : [advisory],
);
const token = process.env["GH_TOKEN"] ?? "";
if (advisories.length === 0) {
	console.log(`${released} fixes no security advisories.`);
} else if (token.length === 0) {
	throw new Error("Set GH_TOKEN to a token that can edit this repository's security advisories.");
} else {
	await Effect.runPromise(
		Effect.forEach(advisories, (id) => publish(token, id), { discard: true }).pipe(
			Effect.provide(FetchHttpClient.layer),
		),
	);
}
