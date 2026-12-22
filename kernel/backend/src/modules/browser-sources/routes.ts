import { CurrentUser } from "@ryot-io/contract/auth-middleware";
import { RyotHttpApi } from "@ryot-io/contract/contract";
import { dieOnDbError } from "@ryot-io/contract/errors";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { IntegrationsService } from "#modules/integrations/service";
import { PluginMessageCatalogs } from "#modules/plugins/catalog/messages";

import { BrowserSourcesService } from "./service";

export const BrowserSourcesRoutesLive = HttpApiBuilder.group(
	RyotHttpApi,
	"browserSources",
	(handlers) =>
		handlers
			.handle("configuration", () =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					const service = yield* BrowserSourcesService;
					return yield* service.configuration(user).pipe(dieOnDbError);
				}),
			)
			.handle("messages", ({ params }) =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					const catalogs = yield* PluginMessageCatalogs;
					return yield* catalogs.forUser(user.id, params.locale).pipe(dieOnDbError);
				}),
			)
			.handle("recognize", ({ params, payload }) =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					const service = yield* BrowserSourcesService;
					return yield* service
						.recognize(user.id, params.integrationId, payload.page)
						.pipe(dieOnDbError);
				}),
			)
			.handle("deliver", ({ params, payload, headers }) =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					const service = yield* IntegrationsService;
					return yield* service
						.deliverFromBrowser(user.id, params.integrationId, {
							body: payload,
							submissionKey: headers["idempotency-key"],
						})
						.pipe(dieOnDbError);
				}),
			)
			.handle("excludeSite", ({ params, payload }) =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					const service = yield* IntegrationsService;
					const excludedSites = yield* service
						.setBrowserSiteExcluded({
							userId: user.id,
							site: payload.site,
							excluded: payload.excluded,
							integrationId: params.integrationId,
						})
						.pipe(dieOnDbError);
					return { excludedSites };
				}),
			),
);
