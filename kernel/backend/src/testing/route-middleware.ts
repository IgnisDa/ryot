import { AdminMiddleware, AuthUnauthorized } from "@ryot-io/instance-contract/admin-auth";
import { Effect, Layer } from "effect";

export const rejectingAdminMiddleware = Layer.succeed(AdminMiddleware, {
	adminToken: () =>
		Effect.fail(new AuthUnauthorized({ reason: { code: "admin-access-required" } })),
});
