// Shows alerts for a tab in the background: Android browsers only take notifications from a worker.

// Tabs stay open for weeks on a phone, and would hold back a new version of this worker until then.
self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("notificationclick", (event) => {
	const { tag, data } = event.notification;
	event.notification.close();
	event.waitUntil(
		self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => {
			const client = windows.find(({ url }) => url === data.page) ?? windows[0];
			if (client === undefined) {
				return self.clients.openWindow(data.target);
			}
			client.postMessage({ tag, kind: "alert-tap" }, []);
			return client.focus();
		}),
	);
});
