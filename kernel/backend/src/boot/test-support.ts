import { TestSupportApi } from "@ryot-io/contract/modules/test-support/contract";
import { Effect, Layer } from "effect";
import { HttpRouter } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";

import { AdminMiddlewareLive } from "#modules/accounts/auth/service";
import { TestSupportServicesLive } from "#modules/test-support/layer";
import { TestSupportRoutesLive } from "#modules/test-support/routes";

import { runtimeServerLayer } from "./layers";
import { mapRouterError, serverLayer } from "./server";

const TestSupportApiLive = HttpApiBuilder.layer(TestSupportApi).pipe(
	Layer.provide(TestSupportRoutesLive),
	Layer.provide(AdminMiddlewareLive),
);

const TestSupportServerLive = serverLayer(
	Layer.effectDiscard(
		Effect.gen(function* () {
			const router = yield* HttpRouter.HttpRouter;
			const api = yield* HttpRouter.toHttpEffect(TestSupportApiLive);
			yield* router.prefixed("/api").add("*", "/test-support/*", api.pipe(mapRouterError));
		}),
	),
).pipe(Layer.provide(TestSupportServicesLive));

/** The production server plus the operations the integration tests drive it with. */
export const TestSupportRuntimeServerLive = runtimeServerLayer(TestSupportServerLive);
