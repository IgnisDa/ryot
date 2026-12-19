import { reserveTestPort } from "@ryot-io/testing/ports";
import { Effect } from "effect";

import {
	createApiKey,
	createAuthenticatedClient,
	createCollection,
	getApiClient,
	makeSession,
} from "~/fixtures/kernel";
import { assertPresent } from "~/support/assertions";
import { expect, it } from "~/support/effect-test";
import {
	buildApiEnv,
	harnessApiEnv,
	startApiProcess,
	startCoreTestInfrastructure,
} from "~/support/provisioning";

it.live("keeps a page private during a server switch-off and recovers access after Pro ends", () =>
	Effect.gen(function* () {
		const bucketName = "ryot-sharing-recovery";
		const infrastructure = yield* startCoreTestInfrastructure({ bucketName });
		const port = yield* reserveTestPort;
		const env = buildApiEnv({
			port,
			extraEnv: harnessApiEnv,
			s3BucketName: bucketName,
			label: "Sharing recovery",
			dbUrl: infrastructure.dbUrl,
			s3Endpoint: infrastructure.s3Endpoint,
			frontendUrl: `http://127.0.0.1:${port}`,
		});
		const original = yield* startApiProcess(env, "Sharing before switch-off");
		const { client, sessionCookie } = yield* createAuthenticatedClient(original.target);
		const key = yield* createApiKey(sessionCookie, "Reading", original.target.apiUrl);
		const agent = makeSession(original.target, { "X-Api-Key": key });
		const collection = yield* createCollection(client, { name: "Shortlist" });
		const source = { id: collection.id, kind: "item" as const };
		const payload = { source, images: false, details: false, intro: "For the weekend" };
		const prepare = client.call((api) => api.publishing.prepare({ payload }));
		const preview = yield* prepare;
		const approval = { preparation: preview.preparation };
		expect(
			yield* Effect.isFailure(agent.call((api) => api.publishing.publish({ payload: approval }))),
		).toBe(true);
		const link = yield* client.call((api) => api.publishing.publish({ payload: approval }));
		const [page] = yield* client.call((api) => api.publishing.pages());
		assertPresent(page, "Missing page");
		const ref = { page: page.page };
		const anon = getApiClient(original.target);
		const open = anon.call((api) =>
			api.visitors.exchange({ payload: { ...ref, token: new URL(link.url).hash.slice(1) } }),
		);
		const read = Effect.flatMap(open, (grant) =>
			anon.call((api) => api.visitors.read({ payload: grant })),
		);
		expect((yield* read).intro).toBe(payload.intro);
		expect(yield* Effect.isFailure(agent.call((api) => api.publishing.pages()))).toBe(true);
		expect(yield* Effect.isFailure(agent.call((api) => api.publishing.dataset()))).toBe(true);
		expect(
			yield* Effect.isFailure(agent.call((api) => api.publishing.review({ payload: ref }))),
		).toBe(true);
		expect(
			yield* Effect.isFailure(
				agent.call((api) => api.publishing.withdraw({ payload: { ...ref, action: "stop" } })),
			),
		).toBe(true);
		expect((yield* read).intro).toBe(payload.intro);
		expect(
			yield* Effect.isFailure(agent.call((api) => api.publishing.copy({ payload: ref }))),
		).toBe(true);
		yield* Effect.sync(() => original.kill("SIGTERM"));
		yield* Effect.promise(() => original.exited);
		const disabled = yield* startApiProcess(
			{
				...env,
				SERVER_DISABLE_PUBLICATIONS: "true",
				SERVER_LOG_FILE: `${env.SERVER_LOG_FILE}.off`,
			},
			"Sharing switched off",
		);
		expect(yield* Effect.isFailure(open)).toBe(true);
		expect(yield* Effect.isFailure(prepare)).toBe(true);
		expect(yield* client.call((api) => api.publishing.pages())).toHaveLength(1);
		yield* Effect.sync(() => disabled.kill("SIGTERM"));
		yield* Effect.promise(() => disabled.exited);
		yield* startApiProcess(
			{ ...env, SERVER_PRO_KEY: "", SERVER_LOG_FILE: `${env.SERVER_LOG_FILE}.community` },
			"Sharing after Pro",
		);
		expect((yield* read).intro).toBe(payload.intro);
		expect(yield* client.call((api) => api.publishing.copy({ payload: ref }))).toEqual(link);
		expect(yield* Effect.isFailure(prepare)).toBe(true);
		yield* client.call((api) => api.publishing.withdraw({ payload: { ...ref, action: "stop" } }));
		expect(yield* Effect.isFailure(open)).toBe(true);
	}),
);
