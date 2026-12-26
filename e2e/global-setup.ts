import { fileURLToPath } from "node:url";

import { startFakeHttpServerScoped } from "@ryot-io/testing/fake-http-server";
import { reserveTestPort } from "@ryot-io/testing/ports";
import { makeTestResourceScope } from "@ryot-io/testing/resource-scope";
import { Effect, FileSystem, Path } from "effect";

import { buildE2eArtifacts } from "./build";
import { provideE2eServices } from "./src/support/e2e-runtime";
import { verifyNativeSandboxProvisioning } from "./src/support/native-sandbox-provisioning";
import {
	buildApiEnv,
	harnessApiEnv,
	startApiProcess,
	startCoreTestInfrastructure,
	waitForFrontend,
} from "./src/support/provisioning";

const S3_BUCKET_NAME = "ryot-test";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
const serverCwd = fileURLToPath(new URL("../apps/server", import.meta.url));

export const prepareE2e = Effect.fnUntraced(function* (args: readonly string[]) {
	if (process.platform === "darwin") {
		yield* Effect.acquireRelease(
			Effect.sync(() =>
				Bun.spawn(["caffeinate", "-i", "-w", String(process.pid)], {
					stdout: "ignore",
					stderr: "ignore",
				}),
			),
			(proc) =>
				Effect.gen(function* () {
					proc.kill();
					yield* Effect.promise(() => proc.exited);
				}),
		);
	}
	yield* buildE2eArtifacts({
		website: args.some((file) => /(?:^|\/)api\/website\/.+\.test\.ts$/.test(file)),
	});
	yield* verifyNativeSandboxProvisioning(repositoryRoot);

	const assembly = Bun.spawnSync(["bun", "run", "assemble"], {
		cwd: serverCwd,
		stdin: "inherit",
		stdout: "inherit",
		stderr: "inherit",
	});
	if (assembly.exitCode !== 0) {
		throw new Error(`Server assembly failed with exit code ${assembly.exitCode}`);
	}
	const verifier = yield* startFakeHttpServerScoped(() =>
		Response.json({ valid: true, expiry: "2030-01-01" }),
	);
	return { SERVER_PRO_KEY: "e2e-pro-key", SERVER_PRO_KEY_VERIFICATION_URL: verifier.url };
});

export default Effect.fn(function* (args: readonly string[]) {
	const resources = yield* Effect.acquireRelease(
		Effect.sync(makeTestResourceScope),
		(acquired) => acquired.close,
	);
	return yield* provideE2eServices(
		resources.run(
			Effect.gen(function* () {
				const proKeyEnv = yield* prepareE2e(args);
				const statementStats = args.some((file) =>
					/\/perf\/(flow-probes|library-check|warm-writes)\.test\.ts$/.test(file),
				);
				const [apiPort, coreInfrastructure] = yield* Effect.all(
					[
						reserveTestPort,
						startCoreTestInfrastructure({ statementStats, bucketName: S3_BUCKET_NAME }),
					],
					{ concurrency: "unbounded" },
				);
				if (statementStats) {
					const db = new Bun.SQL(coreInfrastructure.dbUrl);
					yield* Effect.promise(() => db.unsafe("CREATE EXTENSION pg_stat_statements")).pipe(
						Effect.ensuring(Effect.promise(() => db.close())),
					);
				}
				const frontendUrl = `http://127.0.0.1:${apiPort}`;
				const fs = yield* FileSystem.FileSystem;
				const path = yield* Path.Path;
				const logDirectory = yield* fs.makeTempDirectory({ prefix: "ryot-e2e-server-logs-" });
				const apiEnv = buildApiEnv({
					frontendUrl,
					label: "API",
					port: apiPort,
					s3BucketName: S3_BUCKET_NAME,
					dbUrl: coreInfrastructure.dbUrl,
					s3Endpoint: coreInfrastructure.s3Endpoint,
					extraEnv: {
						...harnessApiEnv,
						...proKeyEnv,
						SERVER_LOG_FILE: path.join(logDirectory, "ryot.log"),
					},
				});
				const apiProcess = yield* startApiProcess(apiEnv, "E2E Setup", {
					shared: true,
					cwd: serverCwd,
				});
				yield* waitForFrontend(apiProcess, frontendUrl);

				return {
					...proKeyEnv,
					E2E_FRONTEND_URL: frontendUrl,
					E2E_API_URL: apiProcess.target.apiUrl,
					E2E_SERVER_PID: String(apiProcess.pid),
					E2E_DATABASE_URL: coreInfrastructure.dbUrl,
					E2E_SERVER_LOG_FILE: String(apiEnv.SERVER_LOG_FILE),
					E2E_ADMIN_ACCESS_TOKEN: apiProcess.target.adminAccessToken,
				};
			}),
		),
	);
});
