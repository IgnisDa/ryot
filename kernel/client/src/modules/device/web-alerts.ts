import { Effect, Schema } from "effect";

import { platformError } from "#/modules/device/service";

const WORKER_PATH = "/notification-worker.js";

export type WebAlert = {
	readonly body: string;
	/** The address of the window that shows the alert. */
	readonly page: string;
	readonly title: string;
	readonly audible: boolean;
	/** Where the alert leads, or `undefined` when the app has no address for it. */
	readonly href: string | undefined;
};

/** The part of `navigator.serviceWorker` that shows alerts. */
type AlertWorkers = {
	readonly register: (path: string) => Promise<AlertWorker>;
	readonly getRegistration: () => Promise<undefined | AlertWorker>;
};

type AlertWorker = {
	readonly showNotification: (title: string, options: NotificationOptions) => Promise<void>;
	readonly getNotifications: (filter: {
		tag?: string;
	}) => Promise<readonly { readonly close: () => void }[]>;
};

const AlertTap = Schema.Struct({ tag: Schema.FiniteFromString, kind: Schema.Literal("alert-tap") });
const decodeAlertTap = Schema.decodeUnknownOption(AlertTap);

export const createWebAlerts = (workers: undefined | AlertWorkers) => {
	let registered: undefined | AlertWorker;
	/** The worker that shows alerts, or nothing in a browser that has none, such as a private window. */
	const register = Effect.suspend(() =>
		registered !== undefined || workers === undefined
			? Effect.succeed(registered)
			: Effect.tryPromise({ catch: platformError, try: () => workers.register(WORKER_PATH) }).pipe(
					Effect.tap((worker) =>
						Effect.sync(() => {
							registered = worker;
						}),
					),
					Effect.orElseSucceed(() => undefined),
				),
	);
	return {
		register,
		/** Takes back the alert `id` shows, or every one without it. */
		close: Effect.fn("closeWebAlerts")(function* (id?: number) {
			const worker =
				registered ??
				(yield* Effect.tryPromise({
					catch: platformError,
					try: () => workers?.getRegistration() ?? Promise.resolve(undefined),
				}));
			if (worker === undefined) {
				return;
			}
			const shown = yield* Effect.tryPromise({
				catch: platformError,
				try: () => worker.getNotifications(id === undefined ? {} : { tag: String(id) }),
			});
			for (const notification of shown) {
				notification.close();
			}
		}),
		show: Effect.fn("showWebAlert")(function* (id: number, alert: WebAlert, onTap: () => void) {
			// No icon: a locked phone has no network, and Chrome holds an alert back until it has loaded one.
			const options = {
				tag: String(id),
				body: alert.body,
				silent: !alert.audible,
				// A tap goes back to this page, and not to another tab that shows Ryot.
				data: { page: alert.page, target: new URL(alert.href ?? alert.page, alert.page).href },
			};
			const worker = yield* register;
			if (worker !== undefined) {
				yield* Effect.tryPromise({
					catch: platformError,
					try: () => worker.showNotification(alert.title, options),
				});
				return;
			}
			yield* Effect.try({
				catch: platformError,
				try: () => {
					const notification = new Notification(alert.title, options);
					notification.addEventListener("click", () => {
						window.focus();
						onTap();
						notification.close();
					});
				},
			});
		}),
	};
};

export const listenWebAlertTaps = (onTap: (id: number) => void) => {
	if (!("serviceWorker" in navigator)) {
		return () => undefined;
	}
	const { serviceWorker } = navigator;
	const receive = ({ data }: MessageEvent<unknown>) => {
		const tap = decodeAlertTap(data);
		if (tap._tag === "Some") {
			onTap(tap.value.tag);
		}
	};
	serviceWorker.addEventListener("message", receive);
	serviceWorker.startMessages();
	return () => serviceWorker.removeEventListener("message", receive);
};
