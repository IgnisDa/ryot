import { afterEach, expect } from "bun:test";

import { defineSandboxTestHost, runSandboxTestScript } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import { execution, hostSuccess } from "../../tests/backend/automations/automation-test-utils";
import { mediaFilesystem, mediaStageInput, resetMediaFilesystem } from "./ingestion.test-support";
import trakt from "./trakt.sandbox";

afterEach(resetMediaFilesystem);

it.live.each([
	["trakt-private", { mode: "user", username: "alice" }, 401],
	["trakt-missing", { mode: "user", username: "nobody" }, 404],
	["trakt-list-url", { mode: "list", url: "https://trakt.tv/users/alice" }, 200],
] as const)(
	"stops with %s",
	([reason, settings, status]) =>
		Effect.gen(function* () {
			mediaFilesystem({});
			const host = defineSandboxTestHost(trakt.manifest, {
				getPluginConfig: () => hostSuccess({ traktClientId: "client" }),
				httpCall: () =>
					Effect.fail({ message: `HTTP ${status}`, data: { status, body: "", headers: {} } }),
			});
			const error = yield* Effect.flip(
				runSandboxTestScript(trakt, mediaStageInput({ settings }), host, execution),
			);
			expect(error).toMatchObject({ reason: { key: `import-failure.${reason}` } });
		}),
	testTimeout,
);
