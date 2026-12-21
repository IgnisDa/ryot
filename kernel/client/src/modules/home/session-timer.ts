import { Effect, Option, Schema } from "effect";

import { type ApiScope, apiScopeKey } from "#/api/scope";
import {
	defineKernelMutation,
	defineKernelQuery,
	type KernelOperationContext,
} from "#/host-services";

const SessionTimer = Schema.Struct({
	elapsed: Schema.Finite,
	startedAt: Schema.NullOr(Schema.Finite),
});
export type SessionTimer = typeof SessionTimer.Type;

export const IDLE_TIMER: SessionTimer = { elapsed: 0, startedAt: null };

const decodeTimer = Schema.decodeUnknownOption(Schema.fromJsonString(SessionTimer));

export const elapsedOf = (timer: SessionTimer, now: number) =>
	timer.startedAt === null ? timer.elapsed : timer.elapsed + Math.max(0, now - timer.startedAt);

export const startTimer = (timer: SessionTimer, now: number): SessionTimer => ({
	startedAt: now,
	elapsed: timer.elapsed,
});

export const pauseTimer = (timer: SessionTimer, now: number): SessionTimer => ({
	startedAt: null,
	elapsed: elapsedOf(timer, now),
});

const timerKey = (scope: ApiScope, appId: string) =>
	`ryot:session-timer:${apiScopeKey(scope)}:${appId}`;

const bestEffort = <A>(fallback: A, evaluate: (storage: Storage) => A) => {
	try {
		return evaluate(globalThis.localStorage);
	} catch {
		return fallback;
	}
};

export const sessionTimerQuery = defineKernelQuery(
	({ input, hostServices }: KernelOperationContext<string>) =>
		Effect.sync(() =>
			bestEffort(IDLE_TIMER, (storage) =>
				Option.getOrElse(
					decodeTimer(storage.getItem(timerKey(hostServices.scope, input))),
					() => IDLE_TIMER,
				),
			),
		),
	{ cancelOnUnmount: true },
);

export const keepSessionTimerMutation = defineKernelMutation(
	({
		input,
		hostServices,
	}: KernelOperationContext<{ readonly appId: string; readonly timer: SessionTimer }>) =>
		Effect.sync(() =>
			bestEffort(undefined, (storage) => {
				const key = timerKey(hostServices.scope, input.appId);
				if (input.timer.startedAt === null && input.timer.elapsed === 0) {
					storage.removeItem(key);
				} else {
					storage.setItem(key, JSON.stringify(input.timer));
				}
			}),
		),
);
