import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import { Effect } from "@ryot-io/plugin-kit/effect";

export const copySourceKey = (
	host: Pick<ScriptHost, "getCurrentIntegration">,
	integration: boolean,
) =>
	integration
		? host.getCurrentIntegration().pipe(Effect.map(({ sourceKey }) => sourceKey))
		: Effect.undefined;
