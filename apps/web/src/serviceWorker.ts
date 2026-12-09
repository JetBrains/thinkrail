export const SERVICE_WORKER_URL = "/sw.js";

interface ServiceWorkerScope {
	readonly isSecureContext: boolean;
	readonly navigator: { readonly serviceWorker?: Pick<ServiceWorkerContainer, "register"> };
}

/** Registers the install-only service worker that makes the app installable; a page without one stays a page. */
export function registerServiceWorker(scope: ServiceWorkerScope = window): void {
	if (!scope.isSecureContext) return;
	void scope.navigator.serviceWorker?.register(SERVICE_WORKER_URL).catch(() => {});
}
