import type { PluginId } from "@ryot-io/contract/schema/brands";
import type { JsonValue } from "@ryot-io/contract/schema/json";

import { createRyotQuery } from "./definitions";
import { useRyotQuery } from "./hooks";

const pluginUserSettingsQuery = createRyotQuery<PluginId, Readonly<Record<string, JsonValue>>>(
	({ input, client }) => client.userSettings(input),
);

export const usePluginUserSettings = (pluginId: PluginId) =>
	useRyotQuery(pluginUserSettingsQuery, pluginId);
