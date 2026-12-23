import { expect, test } from "bun:test";
import { PROTOCOL_VERSION } from "@thinkrail/contracts";
import type { GlobalOverlayProps } from "@thinkrail/extension-api/web";
import { currentTranslator } from "@thinkrail/locales/react";
import { parseHTML } from "linkedom";
import { act, lazy, Suspense, useEffect, useLayoutEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ExtensionOverlays } from "../shell/ExtensionOverlays";
import { deliverExtensionCommand, keyboardClaimed } from "../shell/extensionCommands";
import { useOpenableExtensionPanels } from "../shell/extensionPanelHost";
import {
	currentKeybindings,
	scopeText,
	useKeybindingList,
	useLocalKeymap,
} from "../shell/keybindingState";
import { useAppStore } from "../store";
import { browserLoaderEnvironment, setLoaderEnvironment, syncWebExtensions } from "./loader";
import { webExtensionCommands } from "./registry";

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
	const descriptor = { name, url: "first", api: "1.1" };
	const broken = { name: "broken-overlay", url: "broken", api: "1.1" };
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

test("an overlay hidden while a lazy part loads keeps its subscription and takes the keyboard back when it shows again", async () => {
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
	const root = createRoot(window.document.body);
	const name = "lazy-overlay";
	const seen: string[] = [];
	let load: (module: { default: () => null }) => void = () => {};
	const Part = lazy(
		() =>
			new Promise<{ default: () => null }>((resolve) => {
				load = resolve;
			}),
	);
	useAppStore.setState({
		protocolVersion: PROTOCOL_VERSION,
		disabledExtensions: ["hint-mode"],
		extensionCatalog: [],
	});
	setLoaderEnvironment({
		...browserLoaderEnvironment,
		baseUrl: () => "https://example.test/",
		importModule: async () => ({
			default: {
				name,
				globalOverlay: ({ onCommand, claimKeyboard }: GlobalOverlayProps) => {
					const [open, setOpen] = useState(false);
					useEffect(
						() =>
							onCommand((id) => {
								seen.push(id);
								claimKeyboard(true);
								setOpen(true);
							}),
						[onCommand, claimKeyboard],
					);
					return open ? <Part /> : null;
				},
			},
		}),
	});
	try {
		await act(async () =>
			root.render(
				<Suspense fallback={null}>
					<ExtensionOverlays />
				</Suspense>,
			),
		);
		await act(async () => {
			await syncWebExtensions([{ name, url: "lazy", api: "1.1" }]);
		});
		await act(async () => deliverExtensionCommand(name, "first"));
		expect(keyboardClaimed()).toBe(false);
		await act(async () => load({ default: () => null }));
		expect(keyboardClaimed()).toBe(true);
		await act(async () => deliverExtensionCommand(name, "second"));
		expect(seen).toEqual(["first", "second"]);
	} finally {
		await act(async () => root.unmount());
		expect(keyboardClaimed()).toBe(false);
		await syncWebExtensions([]);
		setLoaderEnvironment(browserLoaderEnvironment);
		useAppStore.setState(old.store);
		globals.window = old.window;
		globals.IS_REACT_ACT_ENVIRONMENT = old.act;
	}
});

test("a local scope is named after the extension that declares it, not one whose name it starts with", async () => {
	const scope = "tools.git.panel";
	const command = { id: "tools.git.open", title: "common.retry", scope, chords: [] };
	setLoaderEnvironment({
		...browserLoaderEnvironment,
		baseUrl: () => "https://example.test/",
		importModule: async (url) => ({
			default: url.endsWith("/git")
				? { name: "tools.git", commands: [command] }
				: { name: "tools", globalOverlay: () => null },
		}),
	});
	try {
		await syncWebExtensions([
			{ name: "tools", url: "tools", api: "1.1" },
			{ name: "tools.git", url: "git", api: "1.1" },
		]);
		expect(scopeText(currentTranslator(), scope, "where")).toContain("tools.git");
	} finally {
		await syncWebExtensions([]);
		setLoaderEnvironment(browserLoaderEnvironment);
	}
});

test("nested package names never share a scope or a command id, in either load order", async () => {
	const key = { code: "KeyM", key: "M" };
	const scope = "gitkit.diff.panel";
	const outer = { id: "gitkit.open", title: "common.retry", scope, chords: [key] };
	const own = { id: "gitkit.own", title: "common.retry", scope: "gitkit.list", chords: [key] };
	const taken = { id: "gitkit.diff.open", title: "common.retry", chords: [] };
	const inner = { id: "gitkit.diff.open", title: "common.retry", scope, chords: [key] };
	setLoaderEnvironment({
		...browserLoaderEnvironment,
		baseUrl: () => "https://example.test/",
		importModule: async (url) => ({
			default: url.endsWith("/diff")
				? { name: "gitkit.diff", commands: [inner] }
				: { name: "gitkit", commands: [outer, own, taken] },
		}),
	});
	const descriptors = [
		{ name: "gitkit", url: "gitkit", api: "1.1" },
		{ name: "gitkit.diff", url: "diff", api: "1.1" },
	];
	try {
		for (const order of [descriptors, [...descriptors].reverse()]) {
			await syncWebExtensions(order);
			const commands = webExtensionCommands([]).filter(({ extension }) =>
				extension.startsWith("gitkit"),
			);
			expect(
				Object.fromEntries(
					commands.map((set) => [set.extension, set.commands.map(({ id }) => id)]),
				),
			).toEqual({ gitkit: ["gitkit.own"], "gitkit.diff": ["gitkit.diff.open"] });
			await syncWebExtensions([]);
		}
	} finally {
		await syncWebExtensions([]);
		setLoaderEnvironment(browserLoaderEnvironment);
	}
});
