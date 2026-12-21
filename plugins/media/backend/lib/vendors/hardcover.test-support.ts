import type { CoreSandboxHostMethodMap } from "@ryot-io/plugin-backend-sdk/core";
import { Effect } from "@ryot-io/plugin-kit/effect";

/** A test host's plugin configuration with a Hardcover API key. */
export const hardcoverTestConfig: CoreSandboxHostMethodMap["getPluginConfig"] = ({
	required: keys = [],
}) => Effect.succeed(Object.fromEntries(keys.map((key) => [key, "hardcover-key"])));
