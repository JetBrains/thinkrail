import { useAppStore } from "@/store";
import { recheckAccess } from "./boot";

/** Rechecks who this page is each time the connection drops: re-signs after a restart, locks a revoked page. */
export function watchAccess(onLocked: () => void = () => location.reload()): () => void {
	let running = false;
	return useAppStore.subscribe((state, previous) => {
		if (state.status !== "disconnected" || previous.status === "disconnected" || running) return;
		running = true;
		void recheckAccess(onLocked).finally(() => {
			running = false;
		});
	});
}
