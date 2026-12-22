import { afterEach, describe, expect, test } from "bun:test";
import { type ExtensionCommandSet, resolveKeybindings } from "../keybindings";
import {
	claimKeyboard,
	createOverlayCommands,
	deliverExtensionCommand,
	extensionHotkey,
	keyboardClaimed,
} from "./extensionCommands";

type Modifiers = Partial<Record<"ctrlKey" | "metaKey" | "altKey" | "shiftKey", boolean>>;

const US_KEYS: Readonly<Record<string, string>> = { KeyF: "f", KeyS: "s", Semicolon: ";" };

const press = (
	code: string,
	modifiers: Modifiers = {},
	ime = false,
	key = US_KEYS[code] ?? "",
) => ({
	code,
	key,
	ctrlKey: false,
	metaKey: false,
	altKey: false,
	shiftKey: false,
	isComposing: ime,
	keyCode: ime ? 229 : 0,
	...modifiers,
});

const hint = (enabled: boolean): ExtensionCommandSet => ({
	extension: "hint-mode",
	enabled,
	commands: [
		{
			id: "hint-mode.show",
			title: "hintMode.shortcuts.show",
			chords: [
				{ code: "KeyF", key: "f" },
				{ code: "Semicolon", key: ";", mod: true },
			],
		},
	],
});

const SHOW = { extension: "hint-mode", id: "hint-mode.show" };

describe("extensionHotkey", () => {
	const keybindings = resolveKeybindings({ platform: "Linux x86_64", extensions: [hint(true)] });

	test("plain F starts outside text entry only; Mod+; anywhere", () => {
		expect(extensionHotkey(press("KeyF"), keybindings, false)).toEqual(SHOW);
		expect(extensionHotkey(press("KeyF"), keybindings, true)).toBeNull();
		expect(extensionHotkey(press("Semicolon", { ctrlKey: true }), keybindings, true)).toEqual(SHOW);
		expect(extensionHotkey(press("Semicolon", { ctrlKey: true }), keybindings, false)).toEqual(
			SHOW,
		);
	});

	test("modifiers are exact, IME composition never fires, and app chords are not extension ones", () => {
		expect(extensionHotkey(press("KeyF", { shiftKey: true }), keybindings, false)).toBeNull();
		expect(extensionHotkey(press("KeyF", { altKey: true }), keybindings, false)).toBeNull();
		expect(extensionHotkey(press("KeyF", {}, true), keybindings, false)).toBeNull();
		expect(
			extensionHotkey(press("Semicolon", { ctrlKey: true }, true), keybindings, false),
		).toBeNull();
		expect(extensionHotkey(press("KeyK", { ctrlKey: true }), keybindings, false)).toBeNull();
	});

	test("a switched-off extension's chords do nothing", () => {
		const off = resolveKeybindings({ platform: "Linux x86_64", extensions: [hint(false)] });
		expect(extensionHotkey(press("KeyF"), off, false)).toBeNull();
		expect(extensionHotkey(press("Semicolon", { ctrlKey: true }), off, false)).toBeNull();
	});

	test("follows a rebind of the extension command", () => {
		const rebound = resolveKeybindings({
			platform: "Linux x86_64",
			overrides: { "hint-mode.show": ["Mod+Alt+KeyY"] },
			extensions: [hint(true)],
		});
		expect(extensionHotkey(press("KeyY", { ctrlKey: true, altKey: true }), rebound, true)).toEqual(
			SHOW,
		);
		expect(extensionHotkey(press("KeyF"), rebound, false)).toBeNull();
		expect(extensionHotkey(press("Semicolon", { ctrlKey: true }), rebound, false)).toBeNull();
	});
});

describe("command delivery and the keyboard claim", () => {
	afterEach(() => {
		claimKeyboard("settings.keyboard", false);
	});

	test("a command reaches only its own extension's listeners until they unsubscribe", () => {
		const hintSeen: string[] = [];
		const otherSeen: string[] = [];
		const hint = createOverlayCommands("hint-mode");
		const other = createOverlayCommands("other");
		const unmountHint = hint.mount();
		const unmountOther = other.mount();
		const stopHint = hint.onCommand((id) => hintSeen.push(id));
		other.onCommand((id) => otherSeen.push(id));
		deliverExtensionCommand("hint-mode", "hint-mode.show");
		stopHint();
		deliverExtensionCommand("hint-mode", "hint-mode.show");
		unmountHint();
		unmountOther();
		expect(hintSeen).toEqual(["hint-mode.show"]);
		expect(otherSeen).toEqual([]);
	});

	test("a throwing listener releases the claim and does not prevent delivery to a sibling", () => {
		const seen: string[] = [];
		const other = createOverlayCommands("other");
		const unmount = other.mount();
		other.onCommand(() => {
			throw new Error("failed");
		});
		other.onCommand((id) => seen.push(id));
		other.claimKeyboard(true);
		deliverExtensionCommand("other", "other.open");
		expect(seen).toEqual(["other.open"]);
		expect(keyboardClaimed()).toBe(false);
		unmount();
	});

	test("an old mount cannot release its replacement or reclaim the keyboard after removal", () => {
		const old = createOverlayCommands("other");
		const current = createOverlayCommands("other");
		const removeOld = old.mount();
		const removeCurrent = current.mount();
		current.claimKeyboard(true);
		removeOld();
		old.claimKeyboard(false);
		expect(keyboardClaimed()).toBe(true);
		removeCurrent();
		old.claimKeyboard(true);
		expect(keyboardClaimed()).toBe(false);
	});

	test("the keyboard stays claimed while any overlay or host control holds a claim", () => {
		const hint = createOverlayCommands("hint-mode");
		const other = createOverlayCommands("other");
		const unmountHint = hint.mount();
		const unmountOther = other.mount();
		expect(keyboardClaimed()).toBe(false);
		hint.claimKeyboard(true);
		other.claimKeyboard(true);
		hint.claimKeyboard(false);
		expect(keyboardClaimed()).toBe(true);
		claimKeyboard("settings.keyboard", true);
		unmountOther();
		unmountHint();
		expect(keyboardClaimed()).toBe(true);
		claimKeyboard("settings.keyboard", false);
		expect(keyboardClaimed()).toBe(false);
	});
});
