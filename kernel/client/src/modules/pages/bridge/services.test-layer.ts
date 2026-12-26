import { Effect, Layer } from "effect";

import { unused } from "#/api/ports.test-layer";
import { BackgroundSubmissionService } from "#/modules/background-submissions/service";
import { PluginOperationsService } from "#/modules/pages/bridge/operations";

const emptySnapshot = { entries: [], recoveries: [], announcement: undefined };

const emptyBackgroundSubmissions = Layer.succeed(BackgroundSubmissionService, {
	open: () =>
		Effect.succeed({
			retry: () => false,
			hold: () => undefined,
			followUp: () => false,
			reserve: () => undefined,
			dismiss: () => undefined,
			dispose: () => undefined,
			releaseRecovery: () => undefined,
			subscribe: () => () => undefined,
			getSnapshot: () => emptySnapshot,
		}),
});

export const pluginBridgeServicesTestLayer = Layer.merge(
	emptyBackgroundSubmissions,
	Layer.succeed(PluginOperationsService, { invoke: unused }),
);
