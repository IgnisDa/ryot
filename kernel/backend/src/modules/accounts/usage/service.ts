import { type AuthorizationContext, isFirstPartyCredential } from "@ryot-io/contract/oauth";
import { KERNEL_NAMESPACE } from "@ryot-io/i18n/message";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { Clock, Context, Effect, Layer, Option, Schema } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import { ServerRelease } from "#platform/build-info";
import { AppConfig } from "#platform/config/service";
import { DatabaseSession } from "#platform/db/session";
import { CurrentUsageOrigin, UsageObserver, type UsageWrite } from "#platform/usage";
import type { usageDay } from "#schema/tables/auth";

import {
	dailyTotals,
	dayMs,
	monthOf,
	recordRun,
	recordSignal,
	recordWrites,
	type usageCatalog,
	type UsageCommand,
} from "./metrics";
import { makeUsageRepository } from "./repository";

/** Changing this asks everyone who agreed again: do so whenever more is counted than they were told. */
const DISCLOSURE = "2026-12";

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
			const repository = yield* makeUsageRepository;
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
					? sha256Hex(
							[
								recipient,
								website,
								DISCLOSURE,
								...catalog.kinds.map(({ name, packageId }) => `${packageId}:${name.key}`),
							].join("\n"),
						)
					: undefined;
			yield* repository.reset(destination).pipe(Effect.orDie);
			const today = Effect.map(Clock.currentTimeMillis, (now) => Math.floor(now / dayMs));
			const packages = new Map<string, string>();
			const packageOf = Effect.fnUntraced(function* (pluginId: null | string) {
				if (pluginId === null) {
					return KERNEL_NAMESPACE;
				}
				const known = packages.get(pluginId) ?? (yield* repository.shippedPackage(pluginId));
				if (known === undefined) {
					return "";
				}
				packages.set(pluginId, known);
				return known;
			});
			const tally = Effect.fnUntraced(function* (
				userId: string,
				record: (row: typeof usageDay.$inferSelect) => void,
			) {
				const row = yield* repository.tally(userId, yield* today);
				record(row);
				yield* repository.save(row);
			});
			/** Counts finished work of an account that agreed to it, without ever failing that work. */
			const observe = Effect.fn("UsageService.observe")(
				function* <E, R>(
					userId: string,
					prepare: Effect.Effect<undefined | ((row: typeof usageDay.$inferSelect) => void), E, R>,
				) {
					if (!destination || !(yield* repository.allowed(userId))) {
						return;
					}
					const record = yield* prepare;
					if (record === undefined) {
						return;
					}
					yield* session.transaction(
						Effect.gen(function* () {
							if ((yield* repository.choice(userId))?.allowed) {
								yield* tally(userId, record);
							}
						}),
					);
				},
				Effect.catchCause((cause) => Effect.logWarning("Usage was not counted", cause)),
			);
			const named = (writes: ReadonlyArray<UsageWrite>) =>
				Effect.forEach(writes, (write) =>
					Effect.map(packageOf(write.pluginId), (packageId) => ({ ...write, packageId })),
				);
			const observer = UsageObserver.of({
				importEnded: ({ runId, userId }) =>
					observe(
						userId,
						Effect.map(repository.run(userId, runId), (run) =>
							run === undefined || run.upgrade
								? undefined
								: ({ counts }) => {
										recordRun(counts, { ...run, failure: run.failure?.code }, catalog);
									},
						),
					),
				wrote: Effect.fnUntraced(function* ({ source, userId, writes }) {
					const imported = source === "import" || source === "integration";
					const origin = imported ? source : yield* CurrentUsageOrigin;
					if (origin === undefined || !(imported || source === "api")) {
						return;
					}
					yield* observe(
						userId,
						Effect.map(named(writes), (all) => (row) => {
							recordWrites(row, { origin, writes: all }, catalog);
						}),
					);
				}),
			});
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
							yield* tally(userId, (row) => {
								row.active = true;
								recordSignal(row, input, catalog, version);
							});
						}
						return {
							recipient,
							destination,
							kinds: catalog.kinds,
							allowed: choice?.allowed ?? null,
							country: choice?.country ?? null,
							ask: !choice && (yield* repository.settledIn(userId, yield* Clock.currentTimeMillis)),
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
							yield* repository.newcomers(day),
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
			return { report, command, observer };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
