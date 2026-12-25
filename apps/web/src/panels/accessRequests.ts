import type { PendingJoin } from "@thinkrail/contracts";
import { t, useT } from "@thinkrail/locales/react";
import { useEffect } from "react";
import { useShallow } from "zustand/react/shallow";
import { useNow } from "../components/useNow";
import type { ActionBadge } from "../lib";
import { SettingsSection, selectWaitingJoins, useAppStore } from "../store";

/** The settings target Review jumps to: the list of who waits, on People & devices. */
export const PENDING_LIST_ID = "access-pending";

const TOAST_SLOT = "access-requests";
const TOAST_DURATION_MS = 20_000;
const announced = new Set<string>();

/** Tells an owner once about each new request for access, in one toast that follows their number and leaves once the requests are on screen or decided. */
export function announceAccessRequests(waiting: readonly PendingJoin[], onScreen: boolean): void {
	const { toasts, pushToast, dismissToast } = useAppStore.getState();
	const [first] = waiting;
	const fresh = waiting.some((join) => !announced.has(join.id));
	for (const join of waiting) announced.add(join.id);
	if (!first || onScreen) {
		for (const toast of toasts) if (toast.slot === TOAST_SLOT) dismissToast(toast.id);
		return;
	}
	const title =
		waiting.length === 1
			? t("panels.accessRequests.toastTitleNamed", { name: first.personName })
			: t("panels.accessRequests.waiting", { count: waiting.length });
	const shown = toasts.find((toast) => toast.slot === TOAST_SLOT);
	if (!fresh && (!shown || shown.title === title)) return;
	pushToast({
		variant: "info",
		slot: TOAST_SLOT,
		title,
		message: t("panels.accessRequests.toastMessage"),
		durationMs: TOAST_DURATION_MS,
		action: {
			label: t("panels.accessRequests.review"),
			onClick: () => useAppStore.getState().openSettings(SettingsSection.People, PENDING_LIST_ID),
		},
	});
}

function useWaitingJoins(): PendingJoin[] {
	const now = useNow();
	return useAppStore(useShallow((s) => selectWaitingJoins(s, now)));
}

/** On the phone's sheet a section shows only after one is opened from the list. */
export function peopleOnScreen(
	state: {
		settingsOpen: boolean;
		settingsSection: SettingsSection;
		settingsSectionOpen: boolean;
	},
	sheet: boolean,
): boolean {
	return (
		state.settingsOpen &&
		state.settingsSection === SettingsSection.People &&
		(!sheet || state.settingsSectionOpen)
	);
}

export function useAccessRequestNotice(sheet = false): void {
	const waiting = useWaitingJoins();
	const onScreen = useAppStore((s) => peopleOnScreen(s, sheet));
	useEffect(() => announceAccessRequests(waiting, onScreen), [waiting, onScreen]);
}

/** What the way to People & devices is badged with while somebody waits for access. */
export function useAccessRequestBadge(): ActionBadge | undefined {
	const t = useT();
	const count = useWaitingJoins().length;
	return count > 0 ? { count, label: t("panels.accessRequests.waiting", { count }) } : undefined;
}
