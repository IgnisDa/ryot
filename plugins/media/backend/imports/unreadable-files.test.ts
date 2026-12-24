import { afterEach, expect } from "bun:test";

import { defineSandboxTestHost, runSandboxTestScript } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import { execution } from "../../tests/backend/automations/automation-test-utils";
import anilist from "./anilist.sandbox";
import goodreads from "./goodreads.sandbox";
import { mediaFilesystem, mediaStageInput, resetMediaFilesystem } from "./ingestion.test-support";
import mediaHistory from "./media-history.sandbox";

afterEach(resetMediaFilesystem);

const text = (value: string) => new TextEncoder().encode(value);

it.live.each([
	["an older Ryot export", mediaHistory, text('{"media": []}'), "not-media-history"],
	["a list cut off halfway", mediaHistory, text('[{"title": "Alien"'), "unreadable-file"],
	["a page saved instead of a list", mediaHistory, text("<!doctype html>"), "unreadable-file"],
	["a list that never closes", anilist, text('{"lists": ['), "unreadable-file"],
	[
		"a table saved in another encoding",
		goodreads,
		Uint8Array.of(0x54, 0xe9, 10),
		"unreadable-file",
	],
] as const)(
	"says what is wrong with %s",
	([, script, contents, reason]) =>
		Effect.gen(function* () {
			mediaFilesystem({ uploadToken: contents });
			const error = yield* Effect.flip(
				runSandboxTestScript(
					script,
					mediaStageInput({}),
					defineSandboxTestHost(script.manifest, {}),
					execution,
				),
			);
			expect(error).toMatchObject({ reason: { key: `import-failure.${reason}` } });
		}),
	testTimeout,
);
