import { expect } from "bun:test";
import { runInNewContext } from "node:vm";

import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { createWebAlerts } from "./web-alerts";

const alert = {
	body: "",
	audible: true,
	title: "Time is up",
	href: "/other/editor?day=2",
	page: "https://one.test/home",
};

const alertWorkers = () => {
	const registered: string[] = [];
	const shown: { readonly title: string; readonly options: NotificationOptions }[] = [];
	const worker = {
		getNotifications: () => Promise.resolve([]),
		showNotification: (title: string, options: NotificationOptions) => {
			shown.push({ title, options });
			return Promise.resolve();
		},
	};
	return {
		shown,
		registered,
		getRegistration: () => Promise.resolve(registered.length === 0 ? undefined : worker),
		register: (path: string) => {
			registered.push(path);
			return Promise.resolve(worker);
		},
	};
};

it.effect("registers its worker once, and only to show an alert", () =>
	Effect.gen(function* () {
		const workers = alertWorkers();
		const alerts = createWebAlerts(workers);
		yield* alerts.close();
		expect(workers.registered).toEqual([]);

		yield* alerts.register;
		yield* alerts.show(7, alert, () => undefined);
		yield* alerts.close();
		yield* alerts.show(8, alert, () => undefined);
		expect(workers.registered).toEqual(["/notification-worker.js"]);
		expect(workers.shown.map(({ options }) => options.tag)).toEqual(["7", "8"]);
	}),
);

it.effect("opens the alert's own target when no window is open", () =>
	Effect.gen(function* () {
		const workers = alertWorkers();
		yield* createWebAlerts(workers).show(7, alert, () => undefined);
		const [{ options }] = workers.shown;
		const opened: string[] = [];
		const handlers = new Map<string, (event: unknown) => void>();
		const source = yield* Effect.promise(() =>
			Bun.file(new URL("../../../public/notification-worker.js", import.meta.url)).text(),
		);
		runInNewContext(source, {
			self: {
				skipWaiting: () => undefined,
				addEventListener: (type: string, handler: (event: unknown) => void) =>
					handlers.set(type, handler),
				clients: {
					matchAll: () => Promise.resolve([]),
					openWindow: (url: string) => {
						opened.push(url);
						return Promise.resolve(null);
					},
				},
			},
		});
		const settled: Promise<unknown>[] = [];
		handlers.get("notificationclick")?.({
			waitUntil: (work: Promise<unknown>) => settled.push(work),
			notification: { tag: options.tag, close: () => undefined, data: options.data as unknown },
		});
		yield* Effect.promise(() => Promise.all(settled));
		expect(opened).toEqual(["https://one.test/other/editor?day=2"]);
	}),
);
