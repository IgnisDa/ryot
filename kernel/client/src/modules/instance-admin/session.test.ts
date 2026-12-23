import { describe, expect, it } from "bun:test";

import { Effect } from "effect";

import { ServerOrigin } from "#/api/origin";
import { makeInstanceAdminSessionService } from "#/modules/instance-admin/session";

const origin = ServerOrigin.make("https://ryot.example");

describe("Server administration sessions", () => {
	it("stores a token behind an unrelated generated session id until cleared", () => {
		const ids = ["session-1", "session-2"];
		const sessions = makeInstanceAdminSessionService(() => ids.shift() ?? "session-fallback");
		const sessionId = Effect.runSync(sessions.create(origin, "admin-secret"));

		expect(sessionId).toBe("session-1");
		expect(sessionId).not.toContain("admin-secret");
		expect(Effect.runSync(sessions.get(sessionId))).toEqual({ origin, token: "admin-secret" });
		expect(Effect.runSync(sessions.get("admin-secret"))).toBeNull();

		Effect.runSync(sessions.clear(sessionId));
		expect(Effect.runSync(sessions.get(sessionId))).toBeNull();
	});

	it("does not share sessions across service instances", () => {
		const first = makeInstanceAdminSessionService(() => "session-1");
		const second = makeInstanceAdminSessionService(() => "session-2");
		const sessionId = Effect.runSync(first.create(origin, "admin-secret"));

		expect(Effect.runSync(second.get(sessionId))).toBeNull();
	});
});
