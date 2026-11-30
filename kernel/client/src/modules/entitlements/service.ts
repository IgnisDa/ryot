import { Effect } from "effect";

import type { ServerOrigin } from "#/api/origin";
import { loadPublicSettings } from "#/modules/server/public-settings";

export const loadEntitlements = (origin: ServerOrigin) =>
	Effect.map(loadPublicSettings(origin), (settings) => settings.entitlements);
