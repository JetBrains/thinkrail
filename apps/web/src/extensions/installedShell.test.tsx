import { expect, test } from "bun:test";
import { PROTOCOL_VERSION } from "@thinkrail/contracts";
import type { GlobalOverlayProps } from "@thinkrail/extension-api/web";
import { parseHTML } from "linkedom";
import { act, useEffect, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { ExtensionOverlays } from "../shell/ExtensionOverlays";
import { deliverExtensionCommand, keyboardClaimed } from "../shell/extensionCommands";
import { useOpenableExtensionPanels } from "../shell/extensionPanelHost";
import { currentKeybindings, useKeybindingList, useLocalKeymap } from "../shell/keybindingState";
import { useAppStore } from "../store";
import { browserLoaderEnvironment, setLoaderEnvironment, syncWebExtensions } from "./loader";

test("an already mounted shell follows late registration, disable, replacement and removal without a reconnect", async () => {
	const globals = globalThis as {
		IS_REACT_ACT_ENVIRONMENT?: boolean | undefined;
		window?: unknown;
	};
	const old = {
		window: globals.window,
		act: globals.IS_REACT_ACT_ENVIRONMENT,
		store: useAppStore.getState(),
	};
	const { window } = parseHTML("<html><body></body></html>");
	globals.window = window;
	globals.IS_REACT_ACT_ENVIRONMENT = true;
	let caught = 0;
	const root = createRoot(window.document.body, {
		onCaughtError: () => {
			caught++;
		},
	});
	const name = "mounted-test";
	const id = `${name}.open`;
	const scope = `${name}.panel`;
	const seen: string[] = [];
	const descriptor = { name, url: "first", api: "1.2" };
	const broken = { name: "broken-overlay", url: "broken", api: "1.2" };
	const disabled = ["hint-mode"];
	useAppStore.setState({
		protocolVersion: PROTOCOL_VERSION,
		disabledExtensions: disabled,
		keybindingOverrides: { [id]: ["Mod+Alt+KeyY"] },
		extensionCatalog: [],
	});
	setLoaderEnvironment({
		...browserLoaderEnvironment,
		baseUrl: () => "https://example.test/",
		importModule: async (url) => ({
			default: url.endsWith("/broken")
				? {
						name: broken.name,
						globalOverlay: () => {
							throw new Error("Broken overlay");
						},
					}
				: {
						name,
						globalOverlay: url.endsWith("/layout")
							? ({ onCommand, claimKeyboard }: GlobalOverlayProps) => {
									useLayoutEffect(() => {
										claimKeyboard(true);
										onCommand(() => seen.push(url));
									}, []);
									return null;
								}
							: ({ onCommand, claimKeyboard }: GlobalOverlayProps) => {
									useEffect(() => {
										claimKeyboard(true);
										onCommand(() => seen.push(url));
										return () => claimKeyboard(false);
									}, []);
									return null;
								},
						commands: [
							{ id, title: "common.retry", chords: [] },
							{
								id: `${name}.local`,
								title: "common.retry",
								scope,
								chords: [{ code: "KeyA", key: "A" }],
							},
						],
						shortcuts: [
							{
								id: `${name}.fixed`,
								title: "common.retry",
								keys: [{ code: "Escape", key: "Esc" }],
							},
						],
						panels: {
							view: {
								title: "common.retry",
								icon: () => null,
								scopes: ["project"],
								load: async () => ({ default: () => null }),
							},
						},
					},
		}),
	});
	let rows: string[] = [];
	let panels: string[] = [];
	let local = false;
	function Reader() {
		rows = useKeybindingList(false)
			.entries.filter((entry) => entry.source === name)
			.map(({ id }) => id);
		panels = useOpenableExtensionPanels().map(({ extension }) => extension);
		local = !!useLocalKeymap().scopes.get(scope)?.length;
		return <ExtensionOverlays />;
	}
	try {
		await act(async () => root.render(<Reader />));
		expect(rows).toEqual([]);
		await act(async () => {
			await syncWebExtensions([broken, descriptor]);
		});
		expect(caught).toBe(1);
		expect(rows).toEqual([id, `${name}.local`, `${name}.fixed`]);
		expect(currentKeybindings().byId.get(id)?.chords[0]?.text).toBe("Mod+Alt+KeyY");
		expect(local).toBe(true);
		expect(panels).toEqual([]);
		await act(async () =>
			useAppStore.setState({
				extensionCatalog: [
					{
						kind: "installed",
						name,
						title: name,
						enabled: true,
						tools: [],
						hasChildExtensions: false,
					},
				],
			}),
		);
		expect(panels).toEqual([name]);
		expect(keyboardClaimed()).toBe(true);
		deliverExtensionCommand(name, id);
		await act(async () => useAppStore.setState({ disabledExtensions: [...disabled, name] }));
		expect(keyboardClaimed()).toBe(false);
		expect(local).toBe(false);
		expect(currentKeybindings().byId.get(id)?.enabled).toBe(false);
		expect(rows).toHaveLength(3);
		expect(panels).toEqual([]);
		deliverExtensionCommand(name, id);
		await act(async () => useAppStore.setState({ disabledExtensions: disabled }));
		await act(async () => {
			await syncWebExtensions([{ ...descriptor, url: "second" }]);
		});
		deliverExtensionCommand(name, id);
		await act(async () => {
			await syncWebExtensions([{ ...descriptor, url: "layout" }]);
		});
		deliverExtensionCommand(name, id);
		expect(keyboardClaimed()).toBe(true);
		await act(async () => {
			await syncWebExtensions([]);
		});
		deliverExtensionCommand(name, id);
		expect(keyboardClaimed()).toBe(false);
		expect(seen).toEqual([
			"https://example.test/first",
			"https://example.test/second",
			"https://example.test/layout",
		]);
		expect(currentKeybindings().byId.has(id)).toBe(false);
		expect(rows).toEqual([]);
		expect(panels).toEqual([]);
	} finally {
		await act(async () => root.unmount());
		await syncWebExtensions([]);
		setLoaderEnvironment(browserLoaderEnvironment);
		useAppStore.setState(old.store);
		globals.window = old.window;
		globals.IS_REACT_ACT_ENVIRONMENT = old.act;
	}
});
