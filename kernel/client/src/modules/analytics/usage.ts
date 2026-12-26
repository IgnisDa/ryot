import { Capacitor } from "@capacitor/core";
import type { ContractRequest, ContractSuccess } from "@ryot-io/contract/client";
import type { RyotClient } from "@ryot-io/plugin-client-sdk";
import { createListeners } from "@ryot-io/ts-utils/listeners";
import { Effect } from "effect";
import { createContext, useContext, useSyncExternalStore } from "react";

import { AuthenticatedApi, bindAuthenticatedGroup } from "#/api/authenticated";
import type { ApiScope } from "#/api/scope";

export type UsageSignal = Extract<Command, { kind: "signal" }>["signal"];
export type UsageStatus = NonNullable<ContractSuccess<"account", "usage">>;
type Command = ContractRequest<"account", "usage">["payload"];
type Snapshot = { readonly failed: boolean; readonly status: null | UsageStatus };

type UsageRuntime = {
	readonly runFork: (effect: Effect.Effect<void>) => unknown;
	readonly runSync: <A>(effect: Effect.Effect<A, never, AuthenticatedApi>) => A;
};

const unknown: Snapshot = { status: null, failed: false };

/** One login's usage statistics: what the account chose, and the signals sent once it agreed. */
export const openUsage = (
	runtime: UsageRuntime,
	scope: ApiScope,
	mutations: RyotClient["mutationCompleted"],
) => {
	const listeners = createListeners();
	let snapshot = unknown;
	const publish = (next: Snapshot) => {
		snapshot = next;
		listeners.notify();
	};
	const send = (payload: Command) =>
		Effect.suspend(() =>
			bindAuthenticatedGroup(runtime.runSync(AuthenticatedApi), "account")(scope, (group) =>
				group.usage({ payload }),
			),
		);
	const refresh = () => {
		runtime.runFork(
			send({ kind: "status" }).pipe(
				Effect.match({
					onFailure: () => publish({ ...snapshot, failed: true }),
					onSuccess: (status) => publish({ status, failed: false }),
				}),
			),
		);
	};
	const unsubscribe = mutations.subscribe({
		hint: () => undefined,
		// The first thing someone saves makes it time to ask.
		refresh: () =>
			Effect.sync(() => {
				if (snapshot.status?.allowed === null && !snapshot.status.ask) {
					refresh();
				}
			}),
	});
	return {
		refresh,
		getSnapshot: () => snapshot,
		subscribe: listeners.subscribe,
		dispose: () => {
			unsubscribe();
			listeners.clear();
		},
		choose: (
			choice: { readonly allowed: boolean } & Pick<UsageStatus, "country" | "destination">,
		) =>
			send({ ...choice, kind: "choose" }).pipe(
				Effect.tap((status) => Effect.sync(() => publish({ status, failed: false }))),
			),
		track: (signal: UsageSignal) => {
			if (!snapshot.status?.allowed) {
				return;
			}
			const platform = Capacitor.getPlatform();
			runtime.runFork(
				send({
					signal,
					kind: "signal",
					release: import.meta.env.RYOT_VERSION,
					destination: snapshot.status.destination,
					platform: platform === "ios" || platform === "android" ? platform : "web",
				}).pipe(Effect.ignore),
			);
		},
	};
};

export type Usage = ReturnType<typeof openUsage>;

export const UsageContext = createContext<null | Usage>(null);

const ignore = () => undefined;
const subscribeNever = () => ignore;
const readUnknown = () => unknown;

export const useTrackUsage = (): Usage["track"] => useContext(UsageContext)?.track ?? ignore;

export const useUsage = () => {
	const usage = useContext(UsageContext);
	const snapshot = useSyncExternalStore(
		usage?.subscribe ?? subscribeNever,
		usage?.getSnapshot ?? readUnknown,
	);
	return { ...snapshot, usage };
};
