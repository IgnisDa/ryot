import { Effect, Layer } from "effect";

import { unused } from "#/api/ports.test-layer";
import { BackgroundSubmissionService } from "#/modules/background-submissions/service";
import { PluginCalendarSources } from "#/modules/pages/bridge/calendar-sources";
import { DeviceStorage } from "#/modules/pages/bridge/device-storage";
import { PluginEnrichment } from "#/modules/pages/bridge/enrichment";
import { PluginEntitySaves } from "#/modules/pages/bridge/entity-saves";
import { PluginOperationsService } from "#/modules/pages/bridge/operations";
import { PluginQueriesService } from "#/modules/pages/bridge/queries";

export const makePluginQueries = (overrides: Partial<PluginQueriesService["Service"]> = {}) =>
	Layer.succeed(PluginQueriesService, { query: unused, ...overrides });

export const makeDeviceStorage = (overrides: Partial<DeviceStorage["Service"]> = {}) =>
	Layer.succeed(DeviceStorage, { outcome: unused, ...overrides });

const makePluginOperations = (overrides: Partial<PluginOperationsService["Service"]> = {}) =>
	Layer.succeed(PluginOperationsService, { invoke: unused, ...overrides });

export const makePluginEntitySaves = (overrides: Partial<PluginEntitySaves["Service"]> = {}) =>
	Layer.succeed(PluginEntitySaves, { outcome: unused, ...overrides });

export const makePluginEnrichment = (overrides: Partial<PluginEnrichment["Service"]> = {}) =>
	Layer.succeed(PluginEnrichment, { outcome: unused, ...overrides });

export const makePluginCalendarSources = (
	overrides: Partial<PluginCalendarSources["Service"]> = {},
) => Layer.succeed(PluginCalendarSources, { outcome: unused, ...overrides });

const emptySnapshot = { entries: [], recoveries: [], announcement: undefined };

const emptyBackgroundSubmissions = Layer.succeed(BackgroundSubmissionService, {
	open: () =>
		Effect.succeed({
			retry: () => false,
			reserve: () => undefined,
			dismiss: () => undefined,
			dispose: () => undefined,
			releaseRecovery: () => undefined,
			subscribe: () => () => undefined,
			getSnapshot: () => emptySnapshot,
		}),
});

export const pluginBridgeServicesTestLayer = Layer.mergeAll(
	emptyBackgroundSubmissions,
	makePluginCalendarSources(),
	makePluginQueries(),
	makeDeviceStorage(),
	makePluginOperations(),
	makePluginEntitySaves(),
	makePluginEnrichment(),
);
