import { sql } from "drizzle-orm";
import { Context, Effect, Layer, Schema } from "effect";

import { DatabaseSession } from "#platform/db/session";
import { providerRateLimit as table } from "#schema/tables/provider-rate-limits";

const NonEmptyString = Schema.String.pipe(Schema.check(Schema.isNonEmpty()));
const PositiveSafeInteger = Schema.Int.pipe(Schema.check(Schema.isGreaterThan(0)));
const SafeInterval = PositiveSafeInteger.pipe(
	Schema.check(Schema.isLessThanOrEqualTo(Math.floor(Number.MAX_SAFE_INTEGER / 10))),
);

/** The longest a provider's `Retry-After` can hold back its host. */
export const PROVIDER_HTTP_RETRY_AFTER_LIMIT_MS = 3_600_000;

export const ProviderHttpAdmissionDeclaration = Schema.Struct({
	key: NonEmptyString,
	intervalMs: SafeInterval,
	requests: PositiveSafeInteger,
});
export type ProviderHttpAdmissionDeclaration = typeof ProviderHttpAdmissionDeclaration.Type;

export class ProviderHttpAdmissionUnavailable extends Schema.TaggedError<
	ProviderHttpAdmissionUnavailable,
	{ readonly brand: unique symbol }
>()("ProviderHttpAdmissionUnavailable", { message: Schema.String }) {}

export const providerHttpSpacingMs = ({ requests, intervalMs }: ProviderHttpAdmissionDeclaration) =>
	Math.ceil(intervalMs / requests);

/** Spaces requests to one provider across every process with one row, whose time is the next free slot. */
export class ProviderHttpAdmissionService extends Context.Service<ProviderHttpAdmissionService>()(
	"@ryot-io/kernel-backend/modules/scripts/host/http-admission/ProviderHttpAdmissionService",
	{
		make: Effect.gen(function* () {
			const session = yield* DatabaseSession;
			const unavailable = Effect.mapError(
				(error: { readonly message: string }) =>
					new ProviderHttpAdmissionUnavailable({ message: error.message }),
			);
			return {
				/** Spaces the next slot from when a request actually leaves, which is later than its slot under load. */
				sending: (declaration: ProviderHttpAdmissionDeclaration) =>
					session
						.detached(
							session.run((db) =>
								db.execute(
									sql`update ${table} set next_allowed_at =
										greatest(${table.nextAllowedAt}, now() + ${providerHttpSpacingMs(declaration)} * interval '1 millisecond')
									where key = ${declaration.key}`,
								),
							),
						)
						.pipe(Effect.asVoid, unavailable),
				block: (declaration: ProviderHttpAdmissionDeclaration, delayMs: number) =>
					session
						.detached(
							session.run((db) =>
								db.execute(
									sql`insert into ${table} (key, next_allowed_at)
									values (${declaration.key}, now() + ${delayMs} * interval '1 millisecond')
									on conflict (key) do update set next_allowed_at =
										greatest(${table.nextAllowedAt}, now() + ${delayMs} * interval '1 millisecond')`,
								),
							),
						)
						.pipe(Effect.asVoid, unavailable),
				/**
				 * Takes the provider's next free slot. With `aheadMs`, a slot further off than that is left to
				 * others, and `waitMs` is how far off it is.
				 */
				reserve: (declaration: ProviderHttpAdmissionDeclaration, aheadMs?: number) =>
					session
						.detached(
							session.run((db) =>
								db.execute<{ wait_ms: number; granted: boolean }>(
									sql`with reserved as (
										insert into ${table} (key, next_allowed_at)
										values (${declaration.key}, now() + ${providerHttpSpacingMs(declaration)} * interval '1 millisecond')
										on conflict (key) do update set next_allowed_at =
											greatest(${table.nextAllowedAt}, now()) + ${providerHttpSpacingMs(declaration)} * interval '1 millisecond'
										${aheadMs === undefined ? sql`` : sql`where ${table.nextAllowedAt} <= now() + ${aheadMs} * interval '1 millisecond'`}
										returning next_allowed_at - ${providerHttpSpacingMs(declaration)} * interval '1 millisecond' as slot
									)
									select true as granted,
										greatest(0, extract(epoch from slot - now()) * 1000)::float8 as wait_ms
									from reserved
									union all
									select false, greatest(0, extract(epoch from ${table.nextAllowedAt} - now()) * 1000)::float8
									from ${table}
									where key = ${declaration.key} and not exists (select from reserved)`,
									"objects",
								),
							),
						)
						.pipe(
							Effect.map(([row]) => ({
								granted: row?.granted ?? false,
								waitMs: Math.ceil(row?.wait_ms ?? 0),
							})),
							unavailable,
						),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
