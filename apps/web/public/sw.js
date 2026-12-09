const APP_NAME = "ThinkRail";
const APP_ROUTE = /^\/(?:#\/v1(?:\/[^\s#?]*)?)?$/;

function appRoute(value) {
	return typeof value === "string" && value.length <= 2048 && APP_ROUTE.test(value) ? value : "/";
}

function payloadOf(event) {
	try {
		const data = event.data ? event.data.json() : null;
		return data !== null && typeof data === "object" ? data : {};
	} catch {
		return {};
	}
}

async function openRoute(route) {
	const url = new URL(route, self.location.origin).href;
	const windows = await self.clients.matchAll({ type: "window" });
	const client = windows.find((candidate) => candidate.focused) ?? windows[0];
	if (!client) {
		await self.clients.openWindow(url);
		return;
	}
	await client.focus();
	if (route === "/" || client.url === url) return;
	try {
		await client.navigate(url);
	} catch {
		await self.clients.openWindow(url);
	}
}

self.addEventListener("install", () => {
	self.skipWaiting();
});

self.addEventListener("activate", (event) => {
	event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
	const data = payloadOf(event);
	const route = appRoute(data.route);
	const title = typeof data.title === "string" && data.title !== "" ? data.title : APP_NAME;
	event.waitUntil(
		self.registration.showNotification(title, {
			body: typeof data.body === "string" ? data.body : "",
			icon: "/icon-192.png",
			tag: route,
			data: { route },
		}),
	);
});

self.addEventListener("notificationclick", (event) => {
	event.notification.close();
	event.waitUntil(openRoute(appRoute(event.notification.data?.route)));
});
