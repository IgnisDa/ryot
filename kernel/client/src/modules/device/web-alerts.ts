import { Effect, Schema } from "effect";

import { platformError } from "#/modules/device/service";

const WORKER_PATH = "/notification-worker.js";

type WebAlert = { readonly body: string; readonly title: string; readonly audible: boolean };

const AlertTap = Schema.Struct({ tag: Schema.FiniteFromString, kind: Schema.Literal("alert-tap") });
const decodeAlertTap = Schema.decodeUnknownOption(AlertTap);

/** The worker that shows alerts, or null in a browser that has none, such as a private window. */
export const alertWorker = Effect.tryPromise({
	catch: platformError,
	try: () =>
		"serviceWorker" in navigator
			? navigator.serviceWorker.register(WORKER_PATH)
			: Promise.resolve(null),
}).pipe(Effect.orElseSucceed(() => null));

export const showWebAlert = Effect.fn("showWebAlert")(function* (
	id: number,
	alert: WebAlert,
	onTap: () => void,
) {
	// No icon: a locked phone has no network, and Chrome holds an alert back until it has loaded one.
	const options = {
		tag: String(id),
		body: alert.body,
		silent: !alert.audible,
		// A tap goes back to this page, and not to another tab that shows Ryot.
		data: { page: window.location.href },
	};
	const worker = yield* alertWorker;
	if (worker !== null) {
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
});

/** Takes back the alert `id` shows, or every one without it. */
export const closeWebAlerts = Effect.fn("closeWebAlerts")(function* (id?: number) {
	const worker = yield* alertWorker;
	if (worker !== null) {
		const shown = yield* Effect.tryPromise({
			catch: platformError,
			try: () => worker.getNotifications(id === undefined ? {} : { tag: String(id) }),
		});
		for (const notification of shown) {
			notification.close();
		}
	}
});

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
