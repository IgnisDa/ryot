import { readServerCompatibility } from "@ryot-io/contract/modules/system/client-compatibility";
import { WORKSPACE_VERSION } from "@ryot-io/contract/modules/system/version";
import { Effect } from "effect";

import { describe, expect, it } from "~/support/effect-test";
import { getApiUrl } from "~/support/harness-target";

describe("GET /system/config client compatibility", () => {
	it.live("reports a checkout server's release and supports every client", () =>
		Effect.gen(function* () {
			expect(yield* readServerCompatibility(getApiUrl())).toEqual({
				version: WORKSPACE_VERSION,
				minimumClientVersion: "0.0.0-0",
			});
		}),
	);
});
