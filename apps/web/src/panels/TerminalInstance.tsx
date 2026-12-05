import type {
	TerminalDataPush,
	TerminalDetachedPush,
	TerminalExitPush,
} from "@thinkrail/contracts";
import { WS_CHANNELS } from "@thinkrail/contracts";
import { ClipboardAddon } from "@xterm/addon-clipboard";
import { FitAddon } from "@xterm/addon-fit";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebFontsAddon } from "@xterm/addon-web-fonts";
import { type ITheme, Terminal as XTerm } from "@xterm/xterm";
import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import "@xterm/xterm/css/xterm.css";
import { i18n, useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import { type ResolvedFont, resolveFont, watchFont } from "@thinkrail/ui/fonts";
import { onThemeSwap } from "@thinkrail/ui/theme";
import { type QuietScrollEdges, QuietScrollFrame } from "@/components/QuietScrollArea";
import { copyText, cssColorToHex, hasPlatformModifier, platformFamily } from "@/lib";
import { SettingsSection, toast, useAppStore } from "../store";
import { errorText, getTransport, wsErrorCode } from "../transport";
import { createPtySizeSync, runAfterTerminalRelayout } from "./ptySizeSync";
import { stripAnsiDim, terminalContrastFloor } from "./terminalContrast";
import { createTerminalCopyOnSelect } from "./terminalCopyOnSelect";
import { createTerminalImeBridge } from "./terminalImeBridge";
import { terminalKeyDecision } from "./terminalKeys";
import { openTerminalLink, resolveTerminalPaths } from "./terminalLinkActions";
import { createTerminalLinkProvider } from "./terminalLinks";
import { createTerminalPrebindBuffer } from "./terminalPrebindBuffer";

const RESIZE_DEBOUNCE_MS = 60;

const RELAYOUT_TIMEOUT_MS = 4000;

function cssVar(name: string): string | undefined {
	return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || undefined;
}

function cssColorVar(name: string): string | undefined {
	return cssColorToHex(cssVar(name) ?? "") || undefined;
}

const ANSI_TOKENS = [
	["black", "--ansi-black"],
	["red", "--ansi-red"],
	["green", "--ansi-green"],
	["yellow", "--ansi-yellow"],
	["blue", "--ansi-blue"],
	["magenta", "--ansi-magenta"],
	["cyan", "--ansi-cyan"],
	["white", "--ansi-white"],
	["brightBlack", "--ansi-bright-black"],
	["brightRed", "--ansi-bright-red"],
	["brightGreen", "--ansi-bright-green"],
	["brightYellow", "--ansi-bright-yellow"],
	["brightBlue", "--ansi-bright-blue"],
	["brightMagenta", "--ansi-bright-magenta"],
	["brightCyan", "--ansi-bright-cyan"],
	["brightWhite", "--ansi-bright-white"],
] as const;

function isHighContrast(): boolean {
	return document.documentElement.dataset.themeContrast === "high";
}

function contrastFloor(): number {
	return terminalContrastFloor(isHighContrast());
}

function readTheme(): ITheme {
	const theme: ITheme = {};
	const bg = cssColorVar("--container-terminal-bg");
	if (bg) theme.background = bg;
	const fg = cssColorVar("--text-default");
	if (fg) theme.foreground = fg;
	const cursor = cssColorVar("--primary");
	if (cursor) theme.cursor = cursor;
	const sel = cssColorVar("--editor-selection-bg");
	if (sel) theme.selectionBackground = sel;
	const selFg = cssColorVar("--editor-selection-text");
	if (selFg) theme.selectionForeground = selFg;
	for (const [slot, name] of ANSI_TOKENS) {
		const color = cssColorVar(name);
		if (color) theme[slot] = color;
	}
	return theme;
}

function tryLoad(fn: () => void): void {
	try {
		fn();
	} catch {}
}

function showLinkHint(element: HTMLElement | undefined, visible: boolean, target?: string): void {
	if (!element) return;
	if (!visible) {
		element.removeAttribute("title");
		return;
	}
	const apple = platformFamily() === "apple";
	element.title =
		target === undefined
			? i18n.t(
					apple ? "panels.terminalInstance.linkHintApple" : "panels.terminalInstance.linkHintOther",
				)
			: i18n.t(
					apple
						? "panels.terminalInstance.linkTargetHintApple"
						: "panels.terminalInstance.linkTargetHintOther",
					{ url: target },
				);
}

interface Props {
	tabKey: string;
	workspaceId: string;
	initialCommand?: string;
}

export default function TerminalInstance({ tabKey, workspaceId, initialCommand }: Props) {
	const t = useT();
	const rootRef = useRef<HTMLDivElement>(null);
	const hostRef = useRef<HTMLDivElement>(null);
	const termRef = useRef<XTerm | null>(null);
	const serverIdRef = useRef<string | null>(null);
	const fitFnRef = useRef<(() => void) | null>(null);
	const reattachRef = useRef<(() => void) | null>(null);
	const initialCommandRef = useRef(initialCommand);
	const [ready, setReady] = useState(false);
	const [exited, setExited] = useState(false);
	const [failureMessage, setFailureMessage] = useState<string | null>(null);
	const [retrying, setRetrying] = useState(false);
	const [detached, setDetached] = useState(false);
	const [scrollEdges, setScrollEdges] = useState<QuietScrollEdges>({
		top: false,
		right: false,
		bottom: false,
		left: false,
	});

	useEffect(() => {
		const host = hostRef.current;
		if (!host) return;

		const initialFocusTarget = document.activeElement;
		const focusedTab =
			initialFocusTarget instanceof Element ? initialFocusTarget.closest('[role="tab"]') : null;
		const initialFocusRequestsTerminal = focusedTab?.parentElement?.dataset.kind === "terminal";
		const font = resolveFont("tr-code-terminal");
		const term = new XTerm({
			allowProposedApi: true,
			cursorBlink: true,
			fontSize: font.size || 13,
			fontFamily: font.family || "monospace",
			fontWeight: font.weight || "normal",
			theme: readTheme(),
			minimumContrastRatio: contrastFloor(),
			scrollback: 5000,
		});
		const fit = new FitAddon();
		term.loadAddon(fit);
		tryLoad(() => {
			term.loadAddon(new Unicode11Addon());
			term.unicode.activeVersion = "11";
		});
		tryLoad(() => term.loadAddon(new ClipboardAddon()));
		const webFonts = new WebFontsAddon(false);
		tryLoad(() => term.loadAddon(webFonts));
		termRef.current = term;
		term.open(host);
		let removalNoticed = false;
		const sendTerminalWrite = (id: string, data: string): void => {
			void getTransport()
				.request("terminal.write", { id, data })
				.then(
					() => {
						removalNoticed = false;
					},
					(error: unknown) => {
						if (removalNoticed || wsErrorCode(error) !== "WORKSPACE_REMOVING") return;
						removalNoticed = true;
						term.write(`\r\n${i18n.t("panels.terminalInstance.workspaceRemoving")}\r\n`);
					},
				);
		};
		const selectionCopy = createTerminalCopyOnSelect({
			getSelection: () => term.getSelection(),
			enabled: () => useAppStore.getState().terminalCopyOnSelect,
			copy: copyText,
			onCopyFailed: () => toast.error(t("settings.terminal.copyOnSelect.copyFailed")),
		});
		const onSelectionChange = term.onSelectionChange(selectionCopy.selectionChanged);
		const onSelectionStart = (event: MouseEvent) => {
			if (event.button === 0) selectionCopy.startSelection();
			else if (event.button === 2) selectionCopy.openContextMenu();
		};
		const onSelectionEnd = (event: MouseEvent) => {
			if (event.button === 0) selectionCopy.endSelection();
		};
		host.addEventListener("mousedown", onSelectionStart, true);
		host.addEventListener("contextmenu", selectionCopy.openContextMenu, true);
		document.addEventListener("mouseup", onSelectionEnd, true);
		window.addEventListener("blur", selectionCopy.cancel);
		const opensLink = (event: MouseEvent) =>
			event.button === 0 && hasPlatformModifier(event) && !term.hasSelection();
		term.options.linkHandler = {
			activate: (event, url) => {
				if (opensLink(event)) openTerminalLink(workspaceId, { kind: "url", url });
			},
			hover: (_event, url) => showLinkHint(term.element, true, url),
			leave: () => showLinkHint(term.element, false),
		};
		const linkProvider = term.registerLinkProvider(
			createTerminalLinkProvider({
				buffer: () => term.buffer.active,
				resolve: (candidates) => resolveTerminalPaths(serverIdRef.current, candidates),
				open: (target) => openTerminalLink(workspaceId, target),
				isActivation: opensLink,
				showHint: (visible) => showLinkHint(term.element, visible),
			}),
		);
		// WebKit feeds the macOS Korean IME to xterm as insertText + insertReplacementText (upstream #5704) — see panels/SPEC.md.
		const imeBridge = createTerminalImeBridge((data) => term.input(data, true));
		const onImeInput = (event: Event): void => {
			if (event instanceof InputEvent) imeBridge.input(event);
		};
		const onImeKeydown = (event: Event): void => {
			if (event instanceof KeyboardEvent) imeBridge.keydown(event);
		};
		const onImeHandover = (): void => imeBridge.flush();
		host.addEventListener("input", onImeInput, true);
		host.addEventListener("keydown", onImeKeydown, true);
		host.addEventListener("compositionstart", onImeHandover, true);
		host.addEventListener("paste", onImeHandover, true);
		host.addEventListener("focusout", onImeHandover);
		const updateScrollEdges = () => {
			const buffer = term.buffer.active;
			const next = {
				top: buffer.viewportY > 0,
				right: false,
				bottom: buffer.viewportY < buffer.baseY,
				left: false,
			};
			setScrollEdges((current) =>
				current.top === next.top && current.bottom === next.bottom ? current : next,
			);
		};
		const onViewportScroll = term.onScroll(updateScrollEdges);
		const onBufferWrite = term.onWriteParsed(updateScrollEdges);
		const onTerminalResize = term.onResize(updateScrollEdges);
		updateScrollEdges();

		term.attachCustomKeyEventHandler((event) => {
			const decision = terminalKeyDecision(event, platformFamily(), term.hasSelection());
			if (decision === null) return true;
			if (typeof decision === "object") {
				const id = serverIdRef.current;
				const data = decision.write;
				if (id) sendTerminalWrite(id, data);
				return false;
			}
			event.preventDefault();
			if (decision === "copy") void copyText(term.getSelection());
			return false;
		});

		const sizeSync = createPtySizeSync(({ cols, rows }) => {
			const id = serverIdRef.current;
			if (!id) return Promise.reject(new Error("terminal is no longer live"));
			return getTransport().request("terminal.resize", { id, cols, rows });
		});
		const applyFit = (): void => {
			if (host.clientWidth === 0 || host.clientHeight === 0) return;
			tryLoad(() => fit.fit());
			if (!serverIdRef.current) return;
			sizeSync.request({ cols: term.cols, rows: term.rows });
		};

		let fitTimer: ReturnType<typeof setTimeout> | undefined;
		const scheduleFit = (): void => {
			clearTimeout(fitTimer);
			fitTimer = setTimeout(applyFit, RESIZE_DEBOUNCE_MS);
		};

		fitFnRef.current = applyFit;
		applyFit();
		requestAnimationFrame(applyFit);

		let prebind = createTerminalPrebindBuffer();
		const writeOutput = (data: string, cb?: () => void): void =>
			term.write(isHighContrast() ? stripAnsiDim(data) : data, cb);
		const writeTruncation = (): void =>
			term.write(`\r\n${i18n.t("panels.terminalInstance.outputTruncated")}\r\n`);
		const writeFrame = (ev: TerminalDataPush): void => {
			if (ev.truncated) writeTruncation();
			writeOutput(ev.data);
		};
		const unsubscribe = getTransport().subscribe(WS_CHANNELS.terminalData, (payload) => {
			const ev = payload as TerminalDataPush;
			if (prebind.acceptData(ev)) return;
			if (ev.id === serverIdRef.current) writeFrame(ev);
		});
		const onData = term.onData((data) => {
			const id = serverIdRef.current;
			if (id) sendTerminalWrite(id, data);
		});

		let attachGeneration = 0;

		const handleExit = (ev: TerminalExitPush): void => {
			if (ev.id !== serverIdRef.current) return;
			serverIdRef.current = null;
			const exitLine =
				ev.exitCode === 0
					? i18n.t("panels.terminalInstance.processExited")
					: i18n.t("panels.terminalInstance.processExitedWithCode", { code: ev.exitCode });
			term.write(`\r\n${exitLine}\r\n`);
			setExited(true);
		};
		const unsubscribeExit = getTransport().subscribe(WS_CHANNELS.terminalExit, (payload) => {
			const ev = payload as TerminalExitPush;
			if (prebind.acceptExit(ev)) return;
			handleExit(ev);
		});
		const unsubscribeDetached = getTransport().subscribe(
			WS_CHANNELS.terminalDetached,
			(payload) => {
				const ev = payload as TerminalDetachedPush;
				if (ev.workspaceId !== workspaceId || ev.tabKey !== tabKey) return;
				serverIdRef.current = null;
				attachGeneration += 1;
				setReady(false);
				setRetrying(false);
				setDetached(true);
			},
		);

		let disposed = false;

		const focusIsInTerminal = (): boolean =>
			rootRef.current?.contains(document.activeElement) === true;
		const attach = (restoreFocus = false): void => {
			if (restoreFocus) setRetrying(true);
			else setFailureMessage(null);
			const spawnedAt = { cols: term.cols, rows: term.rows };
			const startedAt = attachGeneration;
			prebind.stop();
			const attemptPrebind = createTerminalPrebindBuffer();
			prebind = attemptPrebind;
			void getTransport()
				.request("terminal.attach", { workspaceId, tabKey, ...spawnedAt })
				.then(({ id, created, replay }) => {
					if (disposed) return;
					if (attachGeneration !== startedAt || prebind !== attemptPrebind) {
						attemptPrebind.stop();
						return;
					}
					const finishAttach = (): void => {
						if (disposed || attachGeneration !== startedAt || prebind !== attemptPrebind) {
							attemptPrebind.stop();
							return;
						}
						sizeSync.acknowledge(spawnedAt);
						serverIdRef.current = id;
						const buffered = attemptPrebind.bind(id);
						if (buffered.truncated) writeTruncation();
						for (const ev of buffered.frames) writeFrame(ev);
						const restoreTerminalFocus = restoreFocus
							? focusIsInTerminal()
							: initialFocusRequestsTerminal && document.activeElement === initialFocusTarget;
						if (restoreTerminalFocus) {
							flushSync(() => {
								setExited(false);
								setReady(true);
							});
							term.focus();
						} else {
							setExited(false);
							setReady(true);
						}
						setDetached(false);
						setFailureMessage(null);
						setRetrying(false);
						if (buffered.exit) handleExit(buffered.exit);
						applyFit();
						if (created && serverIdRef.current === id && initialCommandRef.current) {
							sendTerminalWrite(id, `${initialCommandRef.current}\r`);
							initialCommandRef.current = undefined;
							useAppStore.getState().consumeTerminalInitialCommand(workspaceId, tabKey);
						}
					};
					if (replay) writeOutput(replay, finishAttach);
					else finishAttach();
				})
				.catch((error) => {
					if (disposed || attachGeneration !== startedAt || prebind !== attemptPrebind) {
						attemptPrebind.stop();
						return;
					}
					attemptPrebind.stop();
					setDetached(false);
					setRetrying(false);
					setFailureMessage(errorText(error, i18n.t("panels.terminalInstance.startFailedDetail")));
				});
		};
		reattachRef.current = () => attach(true);
		const applyFont = (next: ResolvedFont): void => {
			term.options.fontFamily = "monospace";
			term.options.fontFamily = next.family;
			term.options.fontSize = next.size;
			term.options.fontWeight = next.weight;
		};
		void runAfterTerminalRelayout(
			() => webFonts.relayout(),
			() => {
				if (disposed) return;
				const latest = resolveFont("tr-code-terminal");
				const { fontFamily, fontSize, fontWeight } = term.options;
				if (
					fontFamily !== latest.family ||
					fontSize !== latest.size ||
					fontWeight !== latest.weight
				)
					applyFont(latest);
				applyFit();
				attach();
			},
			{
				timeoutMs: RELAYOUT_TIMEOUT_MS,
				onTimeout: () => webFonts.dispose(),
			},
		);

		const resizeObserver = new ResizeObserver(scheduleFit);
		resizeObserver.observe(host);

		const stopThemeWatch = onThemeSwap(() => {
			term.options.theme = readTheme();
			term.options.minimumContrastRatio = contrastFloor();
		});
		const stopFontsWatch = watchFont("tr-code-terminal", ["family", "size", "weight"], (next) => {
			if (disposed) return;
			applyFont(next);
			applyFit();
		});

		return () => {
			disposed = true;
			reattachRef.current = null;
			prebind.stop();
			sizeSync.dispose();
			clearTimeout(fitTimer);
			resizeObserver.disconnect();
			stopThemeWatch();
			stopFontsWatch();
			selectionCopy.dispose();
			onSelectionChange.dispose();
			host.removeEventListener("mousedown", onSelectionStart, true);
			host.removeEventListener("contextmenu", selectionCopy.openContextMenu, true);
			document.removeEventListener("mouseup", onSelectionEnd, true);
			window.removeEventListener("blur", selectionCopy.cancel);
			onData.dispose();
			onViewportScroll.dispose();
			onBufferWrite.dispose();
			onTerminalResize.dispose();
			linkProvider.dispose();
			unsubscribe();
			unsubscribeExit();
			unsubscribeDetached();
			host.removeEventListener("input", onImeInput, true);
			host.removeEventListener("keydown", onImeKeydown, true);
			host.removeEventListener("compositionstart", onImeHandover, true);
			host.removeEventListener("paste", onImeHandover, true);
			host.removeEventListener("focusout", onImeHandover);
			serverIdRef.current = null;
			term.dispose();
		};
	}, [tabKey, workspaceId]);

	useEffect(() => {
		const frame = requestAnimationFrame(() => {
			fitFnRef.current?.();
			termRef.current?.scrollToBottom();
		});
		return () => cancelAnimationFrame(frame);
	}, []);

	const retry = useCallback(() => reattachRef.current?.(), []);
	const openTerminalSettings = useCallback(
		() => useAppStore.getState().openSettings(SettingsSection.Terminal),
		[],
	);

	return (
		<div
			ref={rootRef}
			data-testid="terminal-instance"
			data-tab-key={tabKey}
			data-ready={ready}
			data-exited={exited}
			data-failed={failureMessage !== null}
			data-detached={detached}
			data-visible="true"
			className="absolute inset-0 z-0"
		>
			<QuietScrollFrame
				viewportSelector=".xterm-scrollable-element"
				surface="terminal"
				edges={scrollEdges}
				inert={failureMessage !== null && !ready}
				className="absolute inset-12"
			>
				<div ref={hostRef} data-focus-default className="absolute inset-0" />
			</QuietScrollFrame>
			{detached ? (
				<div
					data-testid="terminal-detached-overlay"
					className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-8 bg-overlay"
				>
					<p className="tr-text-metadata text-text-muted">
						{t("panels.terminalInstance.detached")}
					</p>
					<Button
						variant="outline"
						size="m"
						data-testid="terminal-take-back"
						aria-disabled={retrying}
						onClick={retrying ? undefined : retry}
					>
						{retrying
							? t("panels.terminalInstance.takingBack")
							: t("panels.terminalInstance.takeBack")}
					</Button>
				</div>
			) : null}
			{failureMessage !== null && !detached ? (
				<div
					data-testid="terminal-start-failure"
					className="absolute inset-0 z-30 flex items-center justify-center bg-overlay p-24 text-center"
				>
					<div className="flex flex-col items-center gap-8 rounded-md border border-border-default bg-container-elevated-bg p-16 shadow-sm">
						<div role="alert" className="flex flex-col items-center gap-4">
							<p className="tr-title-compact text-text-default">
								{t("panels.terminalInstance.startFailed")}
							</p>
							<p className="tr-text-metadata text-text-muted">{failureMessage}</p>
						</div>
						<div className="flex items-center gap-8">
							<Button
								variant="outline"
								size="m"
								data-testid="terminal-open-settings"
								disabled={retrying}
								onClick={openTerminalSettings}
							>
								{t("panels.terminalInstance.settings")}
							</Button>
							<Button
								size="m"
								data-testid="terminal-start-retry"
								aria-disabled={retrying}
								onClick={retrying ? undefined : retry}
							>
								{retrying ? t("panels.terminalInstance.retrying") : t("common.retry")}
							</Button>
						</div>
					</div>
				</div>
			) : null}
		</div>
	);
}
