import { CurrentUser } from "@ryot-io/contract/auth-middleware";
import { RyotHttpApi } from "@ryot-io/contract/contract";
import { dieOnDbError } from "@ryot-io/contract/errors";
import { Effect, Layer } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { IntegrationsService } from "#modules/integrations/service";
import { currentUserPluginMessages } from "#modules/plugins/catalog/messages";
import { SandboxRepository } from "#modules/scripts/registry/repository";

import { makeBrowserSourcesService } from "./service";

export const BrowserSourcesRoutesLive = HttpApiBuilder.group(
	RyotHttpApi,
	"browserSources",
	(handlers) =>
		Effect.map(makeBrowserSourcesService, (browser) =>
			handlers
				.handle("configuration", () =>
					Effect.gen(function* () {
						const user = yield* CurrentUser;
						return yield* browser.configuration(user).pipe(dieOnDbError);
					}),
				)
				.handle("messages", ({ params }) => currentUserPluginMessages(params.locale))
				.handle("recognize", ({ params, payload }) =>
					Effect.gen(function* () {
						const user = yield* CurrentUser;
						return yield* browser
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
		),
).pipe(Layer.provide(SandboxRepository.layer));
