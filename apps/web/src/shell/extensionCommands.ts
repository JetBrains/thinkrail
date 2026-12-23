import { isImeComposing } from "@thinkrail/ui/keyboard";
import { reportBoundaryError } from "../components/ErrorBoundary";
import { matchKeybinding, type ResolvedKeybindings } from "../keybindings";
import { isTextEntryTarget } from "../lib";
import { currentKeybindings } from "./keybindingState";

type CommandListener = (id: string) => void;

type ExtensionHotkeyEvent = Parameters<typeof matchKeybinding>[1] &
	Pick<KeyboardEvent, "isComposing" | "keyCode">;

const overlays = new Map<string, { listeners: Set<CommandListener>; claimed: boolean }>();
const hostClaims = new Set<string>();

export function createOverlayCommands(extension: string) {
	const overlay = { listeners: new Set<CommandListener>(), claimed: false };
	return {
		mount() {
			overlays.set(extension, overlay);
			return () => {
				// Keep the listeners and claim: Suspense runs this on hiding and never re-runs passive effects.
				if (overlays.get(extension) === overlay) overlays.delete(extension);
			};
		},
		onCommand(listener: CommandListener) {
			overlay.listeners.add(listener);
			return () => {
				overlay.listeners.delete(listener);
			};
		},
		claimKeyboard(active: boolean) {
			overlay.claimed = active;
		},
	};
}

export function deliverExtensionCommand(extension: string, id: string): void {
	const overlay = overlays.get(extension);
	if (!overlay) return;
	for (const listener of [...overlay.listeners]) {
		try {
			listener(id);
		} catch (error) {
			overlay.claimed = false;
			reportBoundaryError(
				error instanceof Error ? error : new Error("Extension command failed"),
				"extension-command",
			);
		}
	}
}

export function claimKeyboard(owner: string, active: boolean): void {
	if (active) hostClaims.add(owner);
	else hostClaims.delete(owner);
}

export function keyboardClaimed(): boolean {
	if (hostClaims.size > 0) return true;
	for (const overlay of overlays.values()) if (overlay.claimed) return true;
	return false;
}

export function extensionHotkey(
	event: ExtensionHotkeyEvent,
	keybindings: ResolvedKeybindings,
	textEntry: boolean,
): { extension: string; id: string } | null {
	if (isImeComposing(event)) return null;
	const id = matchKeybinding(keybindings, event, { textEntry });
	const extension = id === null ? null : keybindings.byId.get(id)?.extension;
	if (id === null || !extension) return null;
	return { extension, id };
}

export function matchExtensionCommand(extension: string, event: KeyboardEvent): string | null {
	const target = event.composedPath()[0] ?? event.target;
	const hotkey = extensionHotkey(event, currentKeybindings(), isTextEntryTarget(target));
	return hotkey?.extension === extension ? hotkey.id : null;
}
