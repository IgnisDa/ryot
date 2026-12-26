import { describe, expect } from "bun:test";

import {
	defineAutomation,
	signalNotification,
	SignalNotificationError,
} from "@ryot-io/plugin-backend-sdk/automation";
import { signalAutomationInput } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

const signal = (properties: Readonly<Record<string, unknown>>) =>
	signalAutomationInput({
		properties,
		hookSlug: "test-notification",
		signalSchemaSlug: "count.changed",
	});

describe("signal notifications", () => {
	const notifications = signalNotification({
		"count.changed": {
			properties: Schema.Struct({ count: Schema.Finite }),
			notify: ({ count }) => ({ params: { count }, key: "notification.count" }),
		},
	});
	const notification = defineAutomation({
		run: notifications.run,
		slug: "test-notification",
		name: "Test notification",
		trigger: {
			targets: notifications.targets,
			inputProjection: { signal: { properties: ["count"] } },
		},
	});
	it.effect(
		"formats a signal's decoded properties and fails typed on properties it cannot decode",
		() =>
			Effect.gen(function* () {
				expect(yield* notification.run(yield* signal({ count: 2 }))).toEqual({
					changes: { notifications: [{ params: { count: 2 }, key: "notification.count" }] },
				});
				const failure = yield* Effect.flip(notification.run(yield* signal({ count: "two" })));
				expect(failure).toBeInstanceOf(SignalNotificationError);
				expect(failure.message).toContain("count.changed has invalid properties");
			}),
		testTimeout,
	);
});
