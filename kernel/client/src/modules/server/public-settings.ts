import type { Entitlements } from "@ryot-app/contract/schema/entitlement";
import { Effect } from "effect";

import type { ServerOrigin } from "#/api/origin";
import { PublicApi } from "#/api/public";
import type { UmamiSettings } from "#/modules/analytics/payload";

type PublicSettings = {
	readonly entitlements: Entitlements;
	readonly umami: undefined | UmamiSettings;
};

export const loadPublicSettings = (origin: ServerOrigin) =>
	Effect.flatMap(PublicApi, (api) => api.getSystemConfig(origin)).pipe(
		Effect.map((config): PublicSettings => ({
			umami: config.analytics.umami,
			entitlements: config.entitlements,
		})),
		Effect.orElseSucceed((): PublicSettings => ({ entitlements: [], umami: undefined })),
	);
