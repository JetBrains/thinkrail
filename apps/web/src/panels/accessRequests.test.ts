import { afterEach, beforeEach, expect, test } from "bun:test";
import type { AccessState, PendingJoin } from "@thinkrail/contracts";
import { SettingsSection, selectWaitingJoins, useAppStore } from "../store";
import { announceAccessRequests, PENDING_LIST_ID, peopleOnScreen } from "./accessRequests";

const join = (id: string, personName: string, expiresAt = 2_000): PendingJoin => ({
	id,
	personName,
	deviceName: "Laptop",
	role: "prompter",
	createdAt: 0,
	expiresAt,
});

const toastsAfter = (waiting: PendingJoin[], onScreen = false) => {
	announceAccessRequests(waiting, onScreen);
	return useAppStore.getState().toasts;
};

const reset = () => useAppStore.setState({ toasts: [], settingsOpen: false });
beforeEach(reset);
afterEach(reset);

test("a new request is announced once and Review opens People & devices", () => {
	const sam = join("sam", "Sam");
	const [toast, ...others] = toastsAfter([sam]);
	expect(others).toEqual([]);
	expect(toast).toMatchObject({ variant: "info", title: "Sam asks for access" });
	toast?.action?.onClick();
	expect(useAppStore.getState()).toMatchObject({
		settingsOpen: true,
		settingsSection: SettingsSection.People,
		settingsTarget: PENDING_LIST_ID,
	});
	useAppStore.setState({ toasts: [] });
	expect(toastsAfter([sam])).toEqual([]);
});

test("a second request replaces the toast, and it leaves when nobody waits any more", () => {
	const olya = join("olya", "Olya");
	toastsAfter([olya]);
	const toasts = toastsAfter([olya, join("ivan", "Ivan")]);
	expect(toasts.map((toast) => toast.title)).toEqual(["2 people ask for access"]);
	expect(toastsAfter([])).toEqual([]);
});

test("the toast follows how many still wait, and stays away once dismissed", () => {
	const ann = join("ann", "Ann");
	const bob = join("bob", "Bob");
	toastsAfter([ann, bob]);
	const [shown, ...others] = toastsAfter([ann]);
	expect([shown?.title, others]).toEqual(["Ann asks for access", []]);
	expect(toastsAfter([{ ...ann }])).toEqual(shown ? [shown] : []);
	useAppStore.setState({ toasts: [] });
	expect(toastsAfter([ann])).toEqual([]);
});

test("the open People page needs no toast: one shown leaves, and a new request raises none", () => {
	const pat = join("pat", "Pat");
	expect(toastsAfter([pat])).toHaveLength(1);
	expect(toastsAfter([pat], true)).toEqual([]);
	expect(toastsAfter([pat, join("kim", "Kim")], true)).toEqual([]);
	expect(toastsAfter([pat])).toEqual([]);
});

test("only unexpired requests wait, and a connection without access state has none", () => {
	const accessState = { pending: [join("now", "Now"), join("late", "Late", 900)] } as AccessState;
	expect(selectWaitingJoins({ accessState }, 1_000).map((waiting) => waiting.id)).toEqual(["now"]);
	expect(selectWaitingJoins({ accessState: null }, 1_000)).toEqual([]);
});

test("Review opens the People section even when the phone's Settings list is already open", () => {
	useAppStore.setState({ settingsOpen: true, settingsSectionOpen: false });
	const [toast] = toastsAfter([join("lee", "Lee")]);
	toast?.action?.onClick();
	expect(useAppStore.getState().settingsSectionOpen).toBe(true);
});

test("on the phone's sheet the People section counts as on screen only once it is open", () => {
	const state = {
		settingsOpen: true,
		settingsSection: SettingsSection.People,
		settingsSectionOpen: false,
	};
	expect(peopleOnScreen(state, true)).toBe(false);
	expect(peopleOnScreen({ ...state, settingsSectionOpen: true }, true)).toBe(true);
	expect(peopleOnScreen(state, false)).toBe(true);
});
