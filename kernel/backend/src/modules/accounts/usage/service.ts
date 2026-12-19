import { type AuthorizationContext, isFirstPartyCredential } from "@ryot-io/contract/oauth";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { Clock, Context, Effect, Layer, Option, Schema } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import { ServerRelease } from "#platform/build-info";
import { AppConfig } from "#platform/config/service";
import { DatabaseSession } from "#platform/db/session";

import {
	dailyTotals,
	dayMs,
	monthOf,
	recordSignal,
	type usageCatalog,
	type UsageCommand,
} from "./metrics";
import { UsageRepository } from "./repository";

const decodeReceipt = HttpClientResponse.schemaBodyJson(
	Schema.Struct({ sessionId: Schema.String }),
);
export class UsageCatalog extends Context.Service<UsageCatalog, ReturnType<typeof usageCatalog>>()(
	"@ryot-io/kernel-backend/modules/accounts/usage/service/UsageCatalog",
) {}

export class UsageService extends Context.Service<UsageService>()(
	"@ryot-io/kernel-backend/modules/accounts/usage/service/UsageService",
	{
		make: Effect.gen(function* () {
			const config = yield* AppConfig;
			const version = yield* ServerRelease;
			const catalog = yield* UsageCatalog;
			const repository = yield* UsageRepository;
			const session = yield* DatabaseSession;
			const http = yield* HttpClient.HttpClient;
			const recipient = Option.getOrElse(config.umami.hostUrl, () => "")
				.trim()
				.replace(/\/+$/, "");
			const website = Option.getOrElse(config.umami.websiteId, () => "").trim();
			const url = URL.parse(recipient);
			const destination =
				!config.disableTelemetry &&
				website &&
				url &&
				["http:", "https:"].includes(url.protocol) &&
				!url.username &&
				!url.password &&
				!url.search &&
				!url.hash
					? sha256Hex(`${recipient}\n${website}`)
					: undefined;
			yield* repository.reset(destination).pipe(Effect.orDie);
			const today = Effect.map(Clock.currentTimeMillis, (now) => Math.floor(now / dayMs));
			const command = Effect.fn("UsageService.command")(function* (
				userId: string,
				authorization: AuthorizationContext,
				input: UsageCommand,
			) {
				if (
					!destination ||
					authorization.accessClass !== "standard" ||
					authorization.impersonation ||
					!isFirstPartyCredential(authorization.credential)
				) {
					return null;
				}
				return yield* session.transaction(
					Effect.gen(function* () {
						let choice = yield* repository.choice(userId);
						if (input.kind === "choose" && input.destination === destination) {
							choice = {
								userId,
								destination,
								allowed: input.allowed,
								country: input.allowed ? input.country : null,
							};
							yield* repository.choose(choice);
							if (!input.allowed) {
								yield* repository.forget(userId);
							}
						}
						if (input.kind === "signal" && input.destination === destination && choice?.allowed) {
							const day = yield* today;
							const counts = recordSignal(
								yield* repository.counts(userId, day),
								input,
								catalog,
								version,
							);
							yield* repository.save({ day, userId, counts });
						}
						return {
							recipient,
							destination,
							allowed: choice?.allowed ?? null,
							country: choice?.country ?? null,
						};
					}),
				);
			});
			const report = Effect.gen(function* () {
				if (!destination) {
					return;
				}
				const day = (yield* today) - 1;
				const totals = yield* session.transaction(
					Effect.gen(function* () {
						const [claim] = yield* repository.claim(day);
						if (!claim) {
							return undefined;
						}
						const reportTotals = dailyTotals(
							day,
							yield* repository.rows(day),
							config.server.deployment,
							claim.activeMonth,
						);
						if (reportTotals.has("installations")) {
							yield* repository.markMonth(monthOf(day));
						}
						yield* repository.clear(day);
						yield* repository.prune(day);
						return reportTotals;
					}),
				);
				if (!totals) {
					return;
				}
				yield* Effect.forEach(
					totals,
					([metric, data]) =>
						http
							.execute(
								HttpClientRequest.post(`${recipient}/api/send`).pipe(
									HttpClientRequest.setHeader("user-agent", "Ryot/1.0 (aggregate usage)"),
									HttpClientRequest.bodyJsonUnsafe({
										type: "event",
										payload: {
											data,
											website,
											url: "/",
											ip: "127.0.0.1",
											timestamp: day * 86400,
											hostname: "app.invalid",
											name: `daily-${metric}`,
										},
									}),
								),
							)
							.pipe(
								Effect.flatMap(HttpClientResponse.filterStatusOk),
								Effect.flatMap(decodeReceipt),
								Effect.timeout("10 seconds"),
								Effect.catchCause(() => Effect.logWarning("Daily usage submission failed")),
							),
					{ discard: true, concurrency: 4 },
				);
			});
			return { report, command };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(Layer.provide(UsageRepository.layer));
}
