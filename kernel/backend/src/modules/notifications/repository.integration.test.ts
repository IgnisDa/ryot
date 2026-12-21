import { expect } from "bun:test";

import type { NotificationChannelSpecifics } from "@ryot-io/contract/modules/notifications/schemas";
import { UserId } from "@ryot-io/contract/schema/brands";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, Layer } from "effect";

import { revisionDatabaseLayer } from "#modules/plugins/packages/revision.test-support";

import { NotificationsRepository } from "./repository";

layer(NotificationsRepository.layer.pipe(Layer.provideMerge(revisionDatabaseLayer)))((test) => {
	test.effect(
		"persists descriptions with endpoint and recipient details redacted",
		() =>
			Effect.gen(function* () {
				const repository = yield* NotificationsRepository;
				const userId = UserId.make("owner");
				const cases: ReadonlyArray<{
					visible: string;
					secrets: readonly string[];
					channelSpecifics: NotificationChannelSpecifics;
				}> = [
					{
						visible: "https://apprise.example.com",
						secrets: ["user", "password", "/private", "token=secret", "secret-key"],
						channelSpecifics: {
							kind: "apprise",
							key: "secret-key",
							baseUrl: "https://user:password@apprise.example.com/private?token=secret",
						},
					},
					{
						secrets: ["recipient"],
						visible: "r***@example.com",
						channelSpecifics: { kind: "email", recipient: "recipient@example.com" },
					},
					{
						visible: "7890",
						secrets: ["123456", "secret-bot"],
						channelSpecifics: { kind: "telegram", chatId: "1234567890", botToken: "secret-bot" },
					},
				];
				for (const { visible, secrets, channelSpecifics } of cases) {
					const { id: channelId } = yield* repository.createForUser({
						userId,
						channelSpecifics,
						isDisabled: false,
					});
					const stored = yield* repository.findForUser({ userId, channelId });
					expect(stored?.channel).toBe(channelSpecifics.kind);
					expect(stored?.description).toContain(visible);
					for (const secret of secrets) {
						expect(stored?.description).not.toContain(secret);
					}
					yield* repository.deleteForUser({ userId, channelId });
				}
			}),
		testTimeout,
	);

	test.effect(
		"keeps channels created disabled out of delivery reads",
		() =>
			Effect.gen(function* () {
				const repository = yield* NotificationsRepository;
				const userId = UserId.make("owner");
				const created = yield* repository.createForUser({
					userId,
					isDisabled: true,
					channelSpecifics: { kind: "ntfy", topic: "private-topic" },
				});
				expect(created.channel).toBe("ntfy");
				expect(created.isDisabled).toBe(true);
				expect(yield* repository.listEnabledForUser({ userId })).toEqual([]);
				expect(yield* repository.deleteForUser({ userId, channelId: created.id })).toBe(true);
			}),
		testTimeout,
	);

	test.effect(
		"updates only owned channels without returning channel details or secrets",
		() =>
			Effect.gen(function* () {
				const repository = yield* NotificationsRepository;
				const owner = UserId.make("owner");
				const other = UserId.make("recipient");
				const created = yield* repository.createForUser({
					userId: owner,
					isDisabled: false,
					channelSpecifics: { kind: "telegram", chatId: "123456", botToken: "secret-bot-token" },
				});

				expect(
					yield* repository.updateForUser({ body: {}, userId: other, channelId: created.id }),
				).toBeNull();
				expect(
					yield* repository.updateForUser({
						userId: other,
						channelId: created.id,
						body: { isDisabled: true },
					}),
				).toBeNull();
				expect(yield* repository.deleteForUser({ userId: other, channelId: created.id })).toBe(
					false,
				);
				expect(
					(yield* repository.findForUser({ userId: owner, channelId: created.id }))?.isDisabled,
				).toBe(false);
				expect(
					yield* repository.updateForUser({
						userId: owner,
						channelId: created.id,
						body: { isDisabled: true },
					}),
				).toEqual({ id: created.id });
			}),
		testTimeout,
	);
});
