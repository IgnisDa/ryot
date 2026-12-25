// Shows alerts for a tab in the background: Android browsers only take notifications from a worker.
self.addEventListener("notificationclick", (event) => {
	const { tag } = event.notification;
	event.notification.close();
	event.waitUntil(
		self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => {
			const [client] = windows;
			if (client === undefined) {
				return self.clients.openWindow("/");
			}
			client.postMessage({ tag, kind: "alert-tap" }, []);
			return client.focus();
		}),
	);
});
