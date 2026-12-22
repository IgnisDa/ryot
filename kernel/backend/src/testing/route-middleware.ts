import { BrowserAccess } from "@ryot-io/contract/modules/browser-sources/contract";
import { AdminMiddleware, AuthUnauthorized } from "@ryot-io/instance-contract/admin-auth";
import { Effect, Layer } from "effect";

/** Middleware of the endpoints a route test does not call; the whole API needs every one. */
export const rejectingOtherMiddleware = Layer.merge(
	Layer.succeed(AdminMiddleware, {
		adminToken: () =>
			Effect.fail(new AuthUnauthorized({ reason: { code: "admin-access-required" } })),
	}),
	Layer.succeed(BrowserAccess, {
		oauth: () => Effect.fail(new AuthUnauthorized({ reason: { code: "authentication-required" } })),
	}),
);
