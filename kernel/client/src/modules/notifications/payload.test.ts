import { describe, expect, it } from "bun:test";

import { notificationChannelKinds } from "@ryot-io/contract/modules/notifications/types";
import type { SchemaFormValues } from "@ryot-io/plugin-ui-sdk/schema-form";
import { Result } from "effect";

import { createNotificationChannelBody, initialNotificationChannelFormValues } from "./payload";

const complete = {
	ntfy: { topic: "ryot" },
	push_over: { userKey: "user-key" },
	push_safer: { key: "private-key" },
	email: { recipient: "someone@example.com" },
	push_bullet: { accessToken: "access-token" },
	discord: { webhookUrl: "https://discord.com/api/webhooks/1/abc" },
	telegram: { chatId: "-1001234567890", botToken: "123:bot-token" },
	gotify: { token: "app-token", baseUrl: "https://gotify.example.com" },
	apprise: { key: "config-key", baseUrl: "https://apprise.example.com" },
} as const;

const succeed = (kind: keyof typeof complete, values: SchemaFormValues) => {
	const body = createNotificationChannelBody({ kind, values });
	if (Result.isFailure(body)) {
		throw new Error(`expected ${kind} to decode`);
	}
	return body.success;
};

describe("createNotificationChannelBody", () => {
	it.each(notificationChannelKinds)("builds a %s channel from its required fields", (kind) => {
		const body = succeed(kind, { ...complete[kind] });

		expect(body).toEqual<unknown>({ channelSpecifics: { kind, ...complete[kind] } });
	});

	it("omits optional fields the user left blank rather than sending empty strings", () => {
		const body = succeed("ntfy", {
			...initialNotificationChannelFormValues("ntfy"),
			topic: "ryot",
		});

		expect(body.channelSpecifics).toEqual({ kind: "ntfy", topic: "ryot" });
	});

	it("keeps optional fields the user filled in", () => {
		const body = succeed("ntfy", {
			priority: 5,
			topic: "ryot",
			accessToken: "tk_secret",
			baseUrl: "https://ntfy.example.com",
		});

		expect(body.channelSpecifics).toEqual({
			priority: 5,
			kind: "ntfy",
			topic: "ryot",
			accessToken: "tk_secret",
			baseUrl: "https://ntfy.example.com",
		});
	});

	it.each(notificationChannelKinds)("rejects missing required %s specifics", (kind) => {
		expect(Result.isFailure(createNotificationChannelBody({ kind, values: {} }))).toBe(true);
	});

	it("keeps the configured Telegram topic ID", () => {
		const body = succeed("telegram", { ...complete.telegram, messageThreadId: 42 });

		expect(body.channelSpecifics).toEqual({
			kind: "telegram",
			...complete.telegram,
			messageThreadId: 42,
		});
	});

	it("omits the Telegram topic ID when the field is cleared", () => {
		const body = succeed("telegram", { ...complete.telegram, messageThreadId: null });

		expect(body.channelSpecifics).toEqual({ kind: "telegram", ...complete.telegram });
	});

	it.each([
		["zero", 0],
		["a negative number", -1],
		["a fraction", 1.5],
		["text", "invalid"],
	] as const)("rejects %s as a Telegram topic ID", (_label, messageThreadId) => {
		const body = createNotificationChannelBody({
			kind: "telegram",
			values: { ...complete.telegram, messageThreadId },
		});

		expect(Result.isFailure(body)).toBe(true);
	});
});
