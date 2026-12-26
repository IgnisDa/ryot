import { reserveTestPort } from "@ryot-io/testing/ports";
import { Effect } from "effect";

import {
	createApiKey,
	createAuthenticatedClient,
	getApiClient,
	makeSession,
} from "~/fixtures/kernel";
import {
	openLink,
	pageOf,
	publishDraft,
	readMainLink,
	readShared,
	startPage,
} from "~/fixtures/kernel/publishing";
import { createBuiltinMediaLifecycleFixture } from "~/fixtures/plugins/media";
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
		const { entityId } = yield* createBuiltinMediaLifecycleFixture(client, { name: "Moon" });
		const draft = pageOf(
			[
				{ entityId, id: "list", include: [], kind: "item", keepUpdated: true },
				{ id: "note", kind: "text", body: "Bring snacks" },
			],
			{ introduction: "For the weekend" },
		);
		const { page, revision } = yield* publishDraft(client, draft);
		const { url, link } = yield* readMainLink(client, page);
		const anonymous = getApiClient(original.target);
		const open = openLink(page, url, anonymous);
		const read = Effect.flatMap(open, (grant) => readShared(grant, anonymous));
		expect((yield* read).introduction).toBe(draft.introduction);

		const target = { entityId, kind: "item" } as const;
		const start = startPage(client, target);
		yield* start;
		for (const attempt of [
			agent.call((api) => api.publishing.pages()),
			agent.call((api) => api.publishing.sources()),
			agent.call((api) => api.publishing.page({ params: { page } })),
			agent.call((api) => api.publishing.save({ payload: { draft } })),
			agent.call((api) => api.publishing.link({ payload: { page, link } })),
			agent.call((api) => api.publishing.audience({ payload: { page, audience: "private" } })),
			agent.call((api) => api.publishing.remove({ payload: { page } })),
			startPage(agent, target),
		]) {
			expect(yield* Effect.isFailure(attempt)).toBe(true);
		}
		expect((yield* read).introduction).toBe(draft.introduction);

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
		expect(yield* Effect.flip(start)).toMatchObject({ code: "disabled" });
		expect(yield* client.call((api) => api.publishing.pages())).toHaveLength(1);
		yield* Effect.sync(() => disabled.kill("SIGTERM"));
		yield* Effect.promise(() => disabled.exited);

		yield* startApiProcess(
			{ ...env, SERVER_PRO_KEY: "", SERVER_LOG_FILE: `${env.SERVER_LOG_FILE}.community` },
			"Sharing after Pro",
		);
		expect((yield* read).introduction).toBe(draft.introduction);
		expect((yield* readMainLink(client, page)).url).toBe(url);
		const republish = publishDraft(
			client,
			{ ...draft, introduction: "For next weekend" },
			{ revision, id: page },
		);
		expect(yield* Effect.flip(republish)).toMatchObject({ code: "pro" });
		expect((yield* read).introduction).toBe(draft.introduction);
		yield* client.call((api) =>
			api.publishing.audience({ payload: { page, audience: "private" } }),
		);
		expect(yield* Effect.isFailure(open)).toBe(true);
	}),
);
