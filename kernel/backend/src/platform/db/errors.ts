import { DbError, unknownToDbError } from "@ryot-app/contract/errors";
import { EffectDrizzleQueryError } from "drizzle-orm/effect-core";
import { Cause, Effect } from "effect";
import { SqlError } from "effect/sql/SqlError";

const unwrapDatabaseFailure = (failure: unknown): unknown => {
	if (Cause.isCause(failure)) {
		return unwrapDatabaseFailure(Cause.squash(failure));
	}
	if (failure instanceof EffectDrizzleQueryError) {
		return unwrapDatabaseFailure(failure.cause);
	}
	if (failure instanceof SqlError) {
		return unwrapDatabaseFailure(failure.reason.cause);
	}
	return failure;
};

export const databaseError = (failure: unknown) => unknownToDbError(unwrapDatabaseFailure(failure));

type NativeDatabaseError = SqlError | EffectDrizzleQueryError;

type MappedDatabaseError<E> = E extends NativeDatabaseError ? DbError : E;

export function mapDatabaseErrors<A, E, R>(
	effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, MappedDatabaseError<E>, R>;
export function mapDatabaseErrors<A, E, R>(effect: Effect.Effect<A, E, R>) {
	return effect.pipe(
		Effect.mapError((error) =>
			error instanceof EffectDrizzleQueryError || error instanceof SqlError
				? databaseError(error)
				: error,
		),
	);
}

const hasDatabaseErrorCode =
	(...codes: ReadonlyArray<string>) =>
	(error: unknown): error is DbError =>
		error instanceof DbError && error.code !== undefined && codes.includes(error.code);

const isDeadlock = hasDatabaseErrorCode("40P01");

export const isSerializationFailure = hasDatabaseErrorCode("40001", "40P01");

export const isUniqueViolation = hasDatabaseErrorCode("23505");

export const isForeignKeyViolation = hasDatabaseErrorCode("23001", "23503");

export const retryOnDeadlock = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
	effect.pipe(Effect.retry({ times: 2, while: isDeadlock }));

export const retryOnSerializationFailure = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
	effect.pipe(Effect.retry({ times: 2, while: isSerializationFailure }));

export const isUniqueConstraintError = (constraint: string) => (error: unknown) =>
	isUniqueViolation(error) && error.constraint === constraint;
