import { describe, expect, it } from "bun:test";

import { AuthUnauthorized } from "@ryot-io/instance-contract/admin-auth";
import { Cause, Effect, Exit } from "effect";

import { AdminApiError } from "#/api/admin";
import { withAdminAuthorization } from "#/modules/instance-admin/errors";

describe("withAdminAuthorization", () => {
	it("relocks for unauthorized while retaining the original failure cause", () => {
		const calls: string[] = [];
		const cause = Cause.fail(
			new AdminApiError({
				cause: new AuthUnauthorized({ reason: { code: "admin-access-required" } }),
			}),
		);
		const result = Effect.runSyncExit(
			withAdminAuthorization(Effect.failCause(cause), () => calls.push("unauthorized")),
		);
		expect(result).toEqual(Exit.failCause(cause));
		expect(calls).toEqual(["unauthorized"]);
	});
});
