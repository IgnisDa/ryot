import { reserveTestPort } from "@ryot-io/testing/ports";
import { acquireInChildScope, makeTestResourceScope } from "@ryot-io/testing/resource-scope";
import { Effect } from "effect";

import { afterAll, beforeAll, runPromise } from "./effect-test";
import { setFileHarnessTarget } from "./harness-target";
import {
	buildApiEnv,
	harnessApiEnv,
	startApiProcess,
	startCoreTestInfrastructure,
} from "./provisioning";

export const startIsolatedApiServer = Effect.fn("startIsolatedApiServer")(function* (input: {
	readonly label: string;
	readonly frontendHost?: string;
	readonly frontendPort?: number;
	readonly extraEnv?: Record<string, string | undefined>;
}) {
	const bucketName = `ryot-${input.label.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-")}`;
	const [infrastructure, port] = yield* Effect.all(
		[startCoreTestInfrastructure({ bucketName }), reserveTestPort],
		{ concurrency: "unbounded" },
	);
	const env = buildApiEnv({
		port,
		label: input.label,
		s3BucketName: bucketName,
		dbUrl: infrastructure.dbUrl,
		s3Endpoint: infrastructure.s3Endpoint,
		extraEnv: { ...harnessApiEnv, ...input.extraEnv },
		frontendUrl: `http://${input.frontendHost ?? "127.0.0.1"}:${input.frontendPort ?? port}`,
	});
	const apiProcess = yield* startApiProcess(env, input.label);
	return { env, apiProcess, target: apiProcess.target };
}, acquireInChildScope);

export const startIsolatedHarness = (
	label: string,
	extraEnv?: Record<string, string | undefined>,
) => {
	const resources = makeTestResourceScope();
	return resources
		.run(startIsolatedApiServer({ label, extraEnv }))
		.pipe(Effect.map((server) => ({ target: server.target, stop: resources.close })));
};

/**
 * Runs the calling file against its own server. Files that change instance-wide state, such as
 * system plugins, use it so pages open in other files never see those changes.
 */
export const runFileOnIsolatedServer = (label: string, extraEnv?: Record<string, string>) => {
	const resources = makeTestResourceScope();
	beforeAll(() =>
		runPromise(
			resources.run(
				startIsolatedApiServer({ label, extraEnv }).pipe(
					Effect.tap((server) => Effect.sync(() => setFileHarnessTarget(server.target))),
				),
			),
		),
	);
	afterAll(() => runPromise(resources.close));
};
