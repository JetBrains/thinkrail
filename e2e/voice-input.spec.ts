import { existsSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { expect, type Locator, type Page, test, type WebSocketRoute } from "@playwright/test";
import type { SpeechServerMessage } from "@thinkrail/contracts";
import {
	closeSettings,
	openSettingsSection,
	openWorkspaceChat,
	pressPlatformShortcut,
	revealWorkbenchTool,
} from "./fixtures/app";
import { expectComposerText } from "./fixtures/composer";
import { E2E_DATA_DIR, E2E_SPEECH_PORT } from "./fixtures/paths";
import {
	FAKE_SPEECH_TEXT,
	REAL_SPEECH_E2E_ENV,
	SLOW_MODEL_PATH,
	slowModelBytes,
} from "./fixtures/speech";
import { E2eWire } from "./fixtures/wire";

test.skip(process.platform === "win32", "the fake speech runtime is a POSIX shell wrapper");
test.skip(
	process.env[REAL_SPEECH_E2E_ENV] === "1",
	"the real-engine run keeps the fixture manifest off the host",
);
test.describe.configure({ mode: "serial" });
test.use({
	launchOptions: {
		args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"],
	},
});

const SPEECH_DIR = join(E2E_DATA_DIR, "speech");

async function hostWire(baseURL: string | undefined): Promise<E2eWire> {
	if (!baseURL) throw new Error("voice input fixtures need the isolated host URL");
	return E2eWire.connect(Number(new URL(baseURL).port));
}

async function removeVoiceInput(baseURL: string | undefined): Promise<void> {
	const wire = await hostWire(baseURL);
	try {
		await wire.request("speech.remove", {});
	} finally {
		wire.close();
	}
}

async function serveSlowModel(): Promise<() => Promise<void>> {
	const body = slowModelBytes();
	const server = createServer((request, response) => {
		if (request.url !== SLOW_MODEL_PATH) {
			response.writeHead(404).end();
			return;
		}
		response.writeHead(200, { "Content-Length": body.byteLength });
		let offset = 0;
		const timer = setInterval(() => {
			if (offset >= body.byteLength) {
				clearInterval(timer);
				response.end();
				return;
			}
			response.write(body.subarray(offset, offset + 16));
			offset += 16;
		}, 200);
		response.on("close", () => clearInterval(timer));
	});
	await new Promise<void>((resolve) => server.listen(E2E_SPEECH_PORT, "127.0.0.1", resolve));
	return () =>
		new Promise<void>((resolve) => {
			server.closeAllConnections();
			server.close(() => resolve());
		});
}

const mic = (page: Page) => page.getByTestId("speech-mic");
const composerMic = (page: Page) =>
	page.locator('[data-testid="speech-mic"][data-mic-anchor="composer"]');
const listeningMic = (page: Page) =>
	page.locator('[data-testid="speech-mic"][data-mic-state="listening"]');
const fieldMic = (page: Page) =>
	page.locator('[data-testid="speech-mic"][data-mic-anchor="field"]');

async function openChat(page: Page): Promise<void> {
	await openWorkspaceChat(page);
	await page.getByTestId("chat-input").focus();
}

async function installVoice(page: Page): Promise<void> {
	await expect(composerMic(page)).toHaveAttribute("data-mic-state", "offer");
	await composerMic(page).click();
	const offer = page.getByTestId("speech-offer");
	await expect(offer).toContainText("MB");
	await offer.getByTestId("speech-offer-download").click();
	await expect(composerMic(page)).toHaveAttribute("data-mic-state", "ready", { timeout: 20_000 });
}

test.beforeAll(async ({ baseURL }) => {
	await removeVoiceInput(baseURL);
});

test("the composer shows its mic without focus; the first click offers the one-time download, and Not now leaves it uninstalled", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.blur();
	await expect(input).not.toBeFocused();
	await expect(composerMic(page)).toBeVisible();
	await expect(composerMic(page)).toHaveAttribute("data-mic-state", "offer");
	await composerMic(page).click();
	await expect(page.getByTestId("speech-offer")).toBeVisible();
	await expect(input).toBeFocused();
	await page.getByTestId("speech-offer-later").click();
	await expect(page.getByTestId("speech-offer")).toHaveCount(0);
	await expect(composerMic(page)).toHaveAttribute("data-mic-state", "offer");
	expect(existsSync(join(SPEECH_DIR, "installed.json"))).toBe(false);
});

test("the resting composer mic follows the composer when a neighbouring pane opens or closes", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.blur();
	const micInsideComposer = async () => {
		const [field, button] = await Promise.all([
			input.boundingBox(),
			composerMic(page).boundingBox(),
		]);
		if (!field || !button) return false;
		return (
			button.x >= field.x &&
			button.x + button.width <= field.x + field.width &&
			button.y >= field.y &&
			button.y + button.height <= field.y + field.height
		);
	};
	await expect.poll(micInsideComposer).toBe(true);
	const before = await input.boundingBox();
	await pressPlatformShortcut(page, "Shift+J");
	await expect.poll(async () => (await input.boundingBox())?.y).not.toBe(before?.y);
	await expect.poll(micInsideComposer).toBe(true);
	await pressPlatformShortcut(page, "Shift+J");
	await expect.poll(async () => (await input.boundingBox())?.y).toBe(before?.y);
	await expect.poll(micInsideComposer).toBe(true);
});

test("dictation streams into the draft, locks it while listening, and never sends", async ({
	page,
}) => {
	await openChat(page);
	const input = page.getByTestId("chat-input");
	await installVoice(page);
	await input.fill("Please");
	await input.blur();
	await composerMic(page).click();
	await expect(composerMic(page)).toHaveAttribute("data-mic-state", "listening");
	await expect(input).toBeFocused();
	await expect(input).toHaveAttribute("aria-readonly", "true");
	await expect(page.getByTestId("chat-send")).toBeDisabled();
	await expectComposerText(input, `Please ${FAKE_SPEECH_TEXT}`, { timeout: 15_000 });
	await page.keyboard.type("x");
	await expectComposerText(input, `Please ${FAKE_SPEECH_TEXT}`);
	await composerMic(page).click();
	await expect(composerMic(page)).toHaveAttribute("data-mic-state", "ready", { timeout: 15_000 });
	await expect(input).toHaveAttribute("aria-readonly", "false");
	await expectComposerText(input, `Please ${FAKE_SPEECH_TEXT}`);
	await expect(page.getByTestId("chat-send-pill")).toHaveAttribute("data-armed", "true");
	await expect(page.locator('[data-testid="chat-message"][data-role="user"]')).toHaveCount(0);
});

test("dictation resting below a final live table starts a paragraph instead of a table row", async ({
	page,
}) => {
	await openChat(page);
	const input = page.getByTestId("chat-input");
	await expect(composerMic(page)).toHaveAttribute("data-mic-state", /^(offer|ready)$/);
	if ((await composerMic(page).getAttribute("data-mic-state")) === "offer")
		await installVoice(page);
	await input.fill("| k | v |\n|---|---|\n| x | y |");
	await expect(input.locator("[data-composer-cell]")).toHaveCount(4);
	const field = await input.boundingBox();
	if (!field) throw new Error("no field box");
	await page.mouse.click(field.x + 24, field.y + field.height - 2);
	await input.blur();
	await composerMic(page).click();
	await expect(composerMic(page)).toHaveAttribute("data-mic-state", "listening");
	await expect(input.locator(":scope > div").last()).toHaveText(FAKE_SPEECH_TEXT, {
		timeout: 15_000,
	});
	await expect(input.locator("[data-composer-cell]")).toHaveCount(4);
	await composerMic(page).click();
	await expect(composerMic(page)).toHaveAttribute("data-mic-state", "ready", { timeout: 15_000 });
});

test("the keyboard chord toggles dictation, keeping the text; the first Esc stops it in the field, the next leaves", async ({
	page,
}) => {
	await openChat(page);
	const input = page.getByTestId("chat-input");
	await expect(composerMic(page)).toHaveAttribute("data-mic-state", "ready");
	await input.fill("");
	await page.getByTestId("chat-scroll").click();
	await page.keyboard.press("ControlOrMeta+Shift+Space");
	await expect(composerMic(page)).toHaveAttribute("data-mic-state", "listening");
	await expect(input).toBeFocused();
	await expectComposerText(input, /Hello/, { timeout: 15_000 });
	await page.keyboard.press("ControlOrMeta+Shift+Space");
	await expect(composerMic(page)).toHaveAttribute("data-mic-state", "ready", { timeout: 15_000 });
	await page.keyboard.press("ControlOrMeta+Shift+Space");
	await expect(composerMic(page)).toHaveAttribute("data-mic-state", "listening");
	await page.keyboard.press("Escape");
	await expect(composerMic(page)).toHaveAttribute("data-mic-state", "ready", { timeout: 15_000 });
	await expect(input).toBeFocused();
	await expect(input).toHaveAttribute("aria-readonly", "false");
	await expectComposerText(input, /^Hello/);
	await page.keyboard.press("Escape");
	await expect(input).not.toBeFocused();
	await expectComposerText(input, /^Hello/);

	// Switching apps blurs the field but leaves it as document.activeElement.
	await page.keyboard.press("ControlOrMeta+Shift+Space");
	await expect(composerMic(page)).toHaveAttribute("data-mic-state", "listening");
	await input.evaluate((field) => {
		document.hasFocus = () => false;
		field.dispatchEvent(new FocusEvent("blur"));
	});
	await expect(composerMic(page)).toHaveAttribute("data-mic-state", "ready", { timeout: 15_000 });
	await input.evaluate(() => {
		Reflect.deleteProperty(document, "hasFocus");
	});
});

test("clicking the mic while a model downloads cancels the download", async ({ page, baseURL }) => {
	await openChat(page);
	await expect(composerMic(page)).toHaveAttribute("data-mic-state", "ready");
	const stopServer = await serveSlowModel();
	const wire = await hostWire(baseURL);
	try {
		await wire.request("speech.install", { model: "english" });
		await expect(composerMic(page)).toHaveAttribute("data-mic-state", "installing");
		await expect(composerMic(page)).toBeEnabled();
		await expect(composerMic(page)).toHaveAttribute("aria-busy", "true");
		await composerMic(page).click();
		await expect(composerMic(page)).toHaveAttribute("data-mic-state", "ready");
		expect(existsSync(join(SPEECH_DIR, "models", "english.gguf"))).toBe(false);
		expect(existsSync(join(SPEECH_DIR, "models", "english.gguf.partial"))).toBe(false);
	} finally {
		wire.close();
		await stopServer();
	}
});

test("switching voice input off mid-download keeps the download's progress and Cancel in Settings", async ({
	page,
	baseURL,
}) => {
	await openChat(page);
	await expect(composerMic(page)).toHaveAttribute("data-mic-state", "ready");
	const stopServer = await serveSlowModel();
	const wire = await hostWire(baseURL);
	try {
		await openSettingsSection(page, "voice");
		const voice = page.getByTestId("settings-voice");
		await voice.getByTestId("settings-voice-language-english").click();
		await expect(voice.getByTestId("settings-voice-status")).toContainText("Downloading");
		await voice.getByTestId("settings-voice-toggle").click();
		await expect(voice.getByTestId("settings-voice-toggle")).toHaveAttribute(
			"data-active",
			"false",
		);
		await expect(voice.getByTestId("settings-voice-language")).toHaveCount(0);
		await voice.getByTestId("settings-voice-cancel").click();
		await expect(voice.getByTestId("settings-voice-status")).toHaveCount(0);
		expect(existsSync(join(SPEECH_DIR, "models", "english.gguf.partial"))).toBe(false);
	} finally {
		await wire.request("settings.update", { config: { voiceInputEnabled: true } });
		wire.close();
		await stopServer();
	}
	await closeSettings(page);
});

test("a dialog's field gets the mic inside the dialog and Enter cannot create mid-dictation", async ({
	page,
}) => {
	await openChat(page);
	await expect(composerMic(page)).toHaveAttribute("data-mic-state", "ready");
	const dialog = page.getByTestId("new-workspace-dialog");
	await page.getByTestId("add-workspace").first().click();
	await expect(dialog).toBeVisible();
	const prompt = dialog.getByTestId("ws-prompt");
	await prompt.fill("");
	const dialogMic = dialog.getByTestId("speech-mic");
	await expect(dialogMic).toHaveAttribute("tabindex", "-1");
	await dialogMic.click();
	await expect(dialogMic).toHaveAttribute("data-mic-state", "listening");
	await prompt.press("Enter");
	await expect(dialog).toBeVisible();
	await expect(prompt).toHaveValue(FAKE_SPEECH_TEXT, { timeout: 15_000 });
	await dialogMic.click();
	await expect(dialogMic).toHaveAttribute("data-mic-state", "ready", { timeout: 15_000 });
	await expect(prompt).toHaveValue(FAKE_SPEECH_TEXT);

	await dialogMic.click();
	await expect(dialogMic).toHaveAttribute("data-mic-state", "listening");
	await prompt.evaluate((field) => {
		field.addEventListener("thinkrail:dictation", (event) => {
			if (event instanceof CustomEvent && event.detail?.listening === false) {
				field.dataset.dictationEnded = "true";
			}
		});
	});
	const removedPrompt = await prompt.elementHandle();
	await page.keyboard.press("Escape");
	await expect(dialog).toBeHidden();
	await expect
		.poll(() => removedPrompt?.evaluate((field) => field.dataset.dictationEnded), {
			timeout: 15_000,
		})
		.toBe("true");
	await expect(listeningMic(page)).toHaveCount(0);
	await page.getByTestId("chat-input").focus();
	await expect(composerMic(page)).toHaveAttribute("data-mic-state", "ready", { timeout: 15_000 });
});

test("a review comment takes dictation and ⌘↩ cannot send it mid-dictation", async ({ page }) => {
	await openChat(page);
	const worktree = join(E2E_DATA_DIR, "worktrees", "sample-project", "workspace-1");
	writeFileSync(join(worktree, "voice-review.ts"), "export const spoken = true;\n");
	await revealWorkbenchTool(page, "changes");
	await page.getByTestId("change-item").filter({ hasText: "voice-review.ts" }).click();
	const section = page.locator('[data-testid="changes-section"][data-path="voice-review.ts"]');
	await section.getByTestId("hunk-ask-agent").click();
	const composer = section.getByTestId("review-composer");
	const input = composer.getByTestId("review-composer-input");
	await expect(input).toBeFocused();
	const seeded = await input.inputValue();
	const reviewMic = fieldMic(page);
	await reviewMic.click();
	await expect(reviewMic).toHaveAttribute("data-mic-state", "listening");
	await expect(input).toHaveValue(`${seeded}${FAKE_SPEECH_TEXT}`, { timeout: 15_000 });
	await input.press("ControlOrMeta+Enter");
	await expect(composer).toBeVisible();
	await reviewMic.click();
	await expect(reviewMic).toHaveAttribute("data-mic-state", "ready", { timeout: 15_000 });
	await expect(input).toHaveValue(`${seeded}${FAKE_SPEECH_TEXT}`);
	await expect(composer.getByTestId("review-composer-send")).toBeEnabled();
});

test("a field removed mid-dictation ends it even without a blur, and a field that widens gets the mic", async ({
	page,
}) => {
	await openChat(page);
	await expect(composerMic(page)).toHaveAttribute("data-mic-state", "ready");
	await page.evaluate(() => {
		const host = document.createElement("div");
		host.id = "vanish-host";
		host.setAttribute("style", "position:fixed;top:120px;left:120px;z-index:40;padding:8px");
		host.innerHTML =
			'<input id="ext-narrow" type="text" style="width:80px"><input id="ext-vanish" type="text" style="width:240px">';
		document.body.append(host);
	});
	const narrow = page.locator("#ext-narrow");
	await narrow.focus();
	await expect(fieldMic(page)).toBeHidden();
	await narrow.evaluate((field) => {
		field.style.width = "240px";
	});
	await expect(fieldMic(page)).toBeVisible();

	await page.locator("#ext-vanish").focus();
	await fieldMic(page).click();
	await expect(fieldMic(page)).toHaveAttribute("data-mic-state", "listening");
	await page.evaluate(() => {
		// WebKit and Firefox fire no blur or focusout when a focused element is removed.
		const swallow = (event: Event) => event.stopImmediatePropagation();
		window.addEventListener("blur", swallow, true);
		window.addEventListener("focusout", swallow, true);
		document.getElementById("ext-vanish")?.remove();
		setTimeout(() => {
			window.removeEventListener("blur", swallow, true);
			window.removeEventListener("focusout", swallow, true);
		}, 500);
	});
	await expect(fieldMic(page)).toBeHidden();
	await expect(listeningMic(page)).toHaveCount(0, { timeout: 15_000 });
	await page.waitForTimeout(600);
	await page.getByTestId("chat-input").focus();
	await expect(composerMic(page)).toHaveAttribute("data-mic-state", "ready", { timeout: 15_000 });
	await page.evaluate(() => document.getElementById("vanish-host")?.remove());
});

test("any field a page adds gets voice, with no code in it; passwords never do", async ({
	page,
}) => {
	await openChat(page);
	await expect(composerMic(page)).toHaveAttribute("data-mic-state", "ready");
	await page.evaluate(() => {
		const host = document.createElement("div");
		host.id = "extension-host";
		host.setAttribute("style", "position:fixed;top:120px;left:120px;z-index:40;padding:8px");
		host.innerHTML =
			'<input id="ext-input" type="text" style="width:240px"><div id="ext-rich" contenteditable="true" style="width:240px;min-height:40px">Note:</div><input id="ext-secret" type="password" style="width:240px">';
		document.body.append(host);
	});
	const input = page.locator("#ext-input");
	await input.focus();
	await fieldMic(page).click();
	await expect(fieldMic(page)).toHaveAttribute("data-mic-state", "listening");
	await expect(input).toHaveValue(FAKE_SPEECH_TEXT, { timeout: 15_000 });
	await fieldMic(page).click();
	await expect(fieldMic(page)).toHaveAttribute("data-mic-state", "ready", { timeout: 15_000 });
	const rich = page.locator("#ext-rich");
	await rich.click();
	await page.keyboard.press("End");
	await page.keyboard.press("ControlOrMeta+Shift+Space");
	await expect(rich).toHaveText(`Note: ${FAKE_SPEECH_TEXT}`, { timeout: 15_000 });
	await page.keyboard.press("ControlOrMeta+Shift+Space");
	await expect(fieldMic(page)).toHaveAttribute("data-mic-state", "ready", { timeout: 15_000 });
	await page.locator("#ext-secret").focus();
	await expect(fieldMic(page)).toBeHidden();
	await page.evaluate(() => document.getElementById("extension-host")?.remove());
});

test("the chord never reaches the composer behind an open dialog", async ({ page }) => {
	await openChat(page);
	await expect(composerMic(page)).toHaveAttribute("data-mic-state", "ready");
	await page.getByTestId("open-settings").click();
	await expect(page.getByTestId("settings-dialog")).toBeVisible();
	await page.keyboard.press("ControlOrMeta+Shift+Space");
	await page.waitForTimeout(300);
	await expect(composerMic(page)).toHaveAttribute("data-mic-state", "ready");
	await expect(page.getByTestId("chat-input")).toHaveAttribute("aria-readonly", "false");
	await page.keyboard.press("Escape");
});

test("the chord passes through to the agent-text preview, never the composer hidden behind it, and dictates again once it closes", async ({
	page,
}) => {
	await openChat(page);
	const input = page.getByTestId("chat-input");
	await expect(composerMic(page)).toHaveAttribute("data-mic-state", "ready");
	await input.fill("Draft");
	await page.getByTestId("composer-preview-toggle").click();
	const preview = page.getByTestId("composer-preview");
	await expect(preview).toBeFocused();
	await preview.evaluate((region) => {
		region.addEventListener("keydown", (event) => {
			if (event instanceof KeyboardEvent && event.code === "Space")
				region.dataset.chord = "received";
		});
	});
	await page.keyboard.press("ControlOrMeta+Shift+Space");
	await expect(preview).toHaveAttribute("data-chord", "received");
	await expect(preview).toBeFocused();
	await expect(listeningMic(page)).toHaveCount(0);
	await expect(input).toHaveAttribute("aria-readonly", "false");
	await page.keyboard.press("Escape");
	await expect(preview).toHaveCount(0);
	await expect(input).toBeFocused();
	await expectComposerText(input, "Draft");
	await page.keyboard.press("ControlOrMeta+Shift+Space");
	await expect(composerMic(page)).toHaveAttribute("data-mic-state", "listening");
	await expectComposerText(input, `Draft ${FAKE_SPEECH_TEXT}`, { timeout: 15_000 });
	await page.keyboard.press("ControlOrMeta+Shift+Space");
	await expect(composerMic(page)).toHaveAttribute("data-mic-state", "ready", { timeout: 15_000 });
	await expectComposerText(input, `Draft ${FAKE_SPEECH_TEXT}`);
	await input.fill("");
});

async function chordPassesTo(page: Page, target: Locator): Promise<void> {
	await target.evaluate((element) => {
		element.addEventListener("keydown", (event) => {
			if (!(event instanceof KeyboardEvent) || event.code !== "Space") return;
			event.preventDefault();
			if (element instanceof HTMLElement) element.dataset.chord = "received";
		});
	});
	await page.keyboard.press("ControlOrMeta+Shift+Space");
	await expect(target).toHaveAttribute("data-chord", "received");
	await expect(listeningMic(page)).toHaveCount(0);
	await expect(page.getByTestId("chat-input")).toHaveAttribute("aria-readonly", "false");
}

test("in the expanded editor the chord dictates into it from its own buttons, and passes through from the page body, a popover over it and its agent-text preview", async ({
	page,
}) => {
	await openChat(page);
	const input = page.getByTestId("chat-input");
	const composer = page.getByTestId("chat-composer");
	await expect(composerMic(page)).toHaveAttribute("data-mic-state", "ready");
	await input.fill("Draft");
	await page.getByTestId("composer-expand").click();
	await expect(composer).toHaveAttribute("data-maximized", "true");

	await page.getByTestId("composer-insert").focus();
	await page.keyboard.press("ControlOrMeta+Shift+Space");
	await expect(composerMic(page)).toHaveAttribute("data-mic-state", "listening");
	await expect(input).toBeFocused();
	await expectComposerText(input, `Draft ${FAKE_SPEECH_TEXT}`, { timeout: 15_000 });
	await page.keyboard.press("ControlOrMeta+Shift+Space");
	await expect(composerMic(page)).toHaveAttribute("data-mic-state", "ready", { timeout: 15_000 });
	await expect(composer).toHaveAttribute("data-maximized", "true");

	await input.evaluate((field) => field.blur());
	await expect(page.locator("body")).toBeFocused();
	await chordPassesTo(page, page.locator("body"));

	await input.focus();
	await page.getByTestId("model-selector").click();
	const popover = page.locator('[data-radix-popper-content-wrapper] [role="dialog"]');
	await expect(popover).toHaveCount(1);
	await popover.focus();
	await chordPassesTo(page, popover);
	await page.keyboard.press("Escape");
	await expect(popover).toHaveCount(0);

	await input.focus();
	await page.getByTestId("composer-preview-toggle").click();
	const preview = page.getByTestId("composer-preview");
	await expect(preview).toBeFocused();
	await chordPassesTo(page, preview);
	await page.keyboard.press("Escape");
	await expect(preview).toHaveCount(0);
	await expect(input).toBeFocused();
	await expect(composer).toHaveAttribute("data-maximized", "true");
	await page.keyboard.press("Escape");
	await expect(composer).toHaveAttribute("data-maximized", "false");
	await expectComposerText(input, `Draft ${FAKE_SPEECH_TEXT}`);
	await input.fill("");
});

async function setVoiceInput(
	baseURL: string | undefined,
	voiceInputEnabled: boolean,
): Promise<void> {
	const wire = await hostWire(baseURL);
	try {
		await wire.request("settings.update", { config: { voiceInputEnabled } });
	} finally {
		wire.close();
	}
}

test("turning voice input off stops a dictation, hides every mic and frees the chord", async ({
	page,
	baseURL,
}) => {
	await openChat(page);
	const input = page.getByTestId("chat-input");
	await input.fill("");
	await page.keyboard.press("ControlOrMeta+Shift+Space");
	await expect(composerMic(page)).toHaveAttribute("data-mic-state", "listening");
	try {
		await setVoiceInput(baseURL, false);
		await expect(mic(page)).toHaveCount(0);
		await expect(input).toHaveAttribute("aria-readonly", "false");
		await input.focus();
		await page.keyboard.press("ControlOrMeta+Shift+Space");
		await page.waitForTimeout(300);
		await expect(mic(page)).toHaveCount(0);
		await expect(input).toHaveAttribute("aria-readonly", "false");
	} finally {
		await setVoiceInput(baseURL, true);
	}
	await input.blur();
	await input.focus();
	await expect(composerMic(page)).toHaveAttribute("data-mic-state", "ready");
});

async function scriptSpeech(page: Page) {
	const received: string[] = [];
	let socket: WebSocketRoute | undefined;
	await page.routeWebSocket(/\/speech(\?|$)/, (route) => {
		socket = route;
		route.onMessage((message) => {
			if (typeof message !== "string") return;
			const { type } = JSON.parse(message);
			received.push(type);
			if (type !== "start") return;
			route.send(JSON.stringify({ type: "ready" }));
			route.send(JSON.stringify({ type: "partial", text: "review" }));
		});
	});
	return {
		received: () => received,
		send: (message: SpeechServerMessage) => {
			if (!socket) throw new Error("The speech socket is not connected");
			socket.send(JSON.stringify(message));
		},
	};
}

test("a final that arrives after the composer loses focus still lands, without scrolling it or taking focus back", async ({
	page,
}) => {
	const speech = await scriptSpeech(page);
	await openChat(page);
	const input = page.getByTestId("chat-input");
	await expect(composerMic(page)).toHaveAttribute("data-mic-state", "ready");
	const lines = Array.from({ length: 80 }, (_, index) => `line ${index + 1}`);
	await input.fill([...lines, "Please"].join("\n"));
	await page.keyboard.press("ControlOrMeta+Shift+Space");
	await expect(composerMic(page)).toHaveAttribute("data-mic-state", "listening");
	await expect(input).toHaveText(/Please review$/, { timeout: 15_000 });

	await page.getByTestId("chat-scroll").click();
	await expect(input).not.toBeFocused();
	await expect.poll(speech.received).toContain("stop");
	const overflow = await input.evaluate((field) => {
		field.scrollTop = 0;
		return field.scrollHeight - field.clientHeight;
	});
	expect(overflow).toBeGreaterThan(0);
	speech.send({ type: "final", text: "review changes" });
	speech.send({ type: "ended" });
	await expect(composerMic(page)).toHaveAttribute("data-mic-state", "ready", { timeout: 15_000 });
	await expect(input).toHaveText(/Please review changes$/);
	await expect(input).not.toBeFocused();
	expect(await input.evaluate((field) => field.scrollTop)).toBe(0);
	await input.fill("");
});

test("the chord never dictates into a composer that is read-only while its files copy", async ({
	page,
}) => {
	await openChat(page);
	const input = page.getByTestId("chat-input");
	await expect(composerMic(page)).toHaveAttribute("data-mic-state", "ready");
	let release = () => {};
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	await page.route("**/attachments/**", async (route) => {
		await gate;
		const pass = route.request().failure() === null ? route.continue() : route.abort();
		await pass.catch(() => undefined);
	});
	const uploading = page.getByTestId("composer-files-uploading");
	try {
		await page
			.getByTestId("composer-attach-input")
			.setInputFiles([
				{ name: "voice.txt", mimeType: "text/plain", buffer: Buffer.from("notes\n") },
			]);
		await input.fill("With the file");
		await input.press("Enter");
		await expect(uploading).toBeVisible();
		await expect(input).toHaveAttribute("aria-readonly", "true");
		await input.focus();
		await input.evaluate((field) => {
			field.addEventListener("keydown", (event) => {
				if (event instanceof KeyboardEvent && event.code === "Space")
					field.dataset.chord = "received";
			});
		});
		await page.keyboard.press("ControlOrMeta+Shift+Space");
		await expect(input).toHaveAttribute("data-chord", "received");
		await expect(listeningMic(page)).toHaveCount(0);
		await expectComposerText(input, "With the file");
		await input.press("Escape");
		await expect(uploading).toHaveCount(0);
		await expectComposerText(input, "With the file");
	} finally {
		release();
		await page.unroute("**/attachments/**");
	}
	await page.getByTestId("composer-file").getByRole("button").click();
	await expect(page.getByTestId("composer-file")).toHaveCount(0);
	await input.fill("");
});

test("Settings turns voice input off and back on, and Delete frees its files and brings the offer back", async ({
	page,
}) => {
	await openChat(page);
	await expect(composerMic(page)).toHaveAttribute("data-mic-state", "ready");
	await openSettingsSection(page, "voice");
	const voice = page.getByTestId("settings-voice");
	await expect(voice.getByTestId("settings-voice-status")).toContainText("Ready");
	await expect(voice).not.toContainText("nemo-speech");
	const allLanguages = voice.getByTestId("settings-voice-language-all");
	await expect(allLanguages).toHaveAttribute("data-active", "true");
	await expect(voice.getByTestId("settings-voice-shortcut-keys")).toContainText("Space");

	// Changing the language downloads a model, so an arrow only moves a pending pick.
	await allLanguages.focus();
	await page.keyboard.press("ArrowRight");
	await expect(voice.getByTestId("settings-voice-language-english")).toHaveAttribute(
		"data-pending",
		"true",
	);
	await expect(voice.getByText("Press Enter to apply")).toBeVisible();
	await expect(voice.getByTestId("settings-voice-status")).toContainText("Ready");
	await page.keyboard.press("Escape");
	await expect(voice.getByText("Press Enter to apply")).toHaveCount(0);
	await expect(voice.getByTestId("settings-voice-language")).toBeFocused();
	await expect(allLanguages).toHaveAttribute("data-active", "true");

	const toggle = voice.getByTestId("settings-voice-toggle");
	await toggle.click();
	await expect(toggle).toHaveAttribute("data-active", "false");
	await expect(voice.getByTestId("settings-voice-status")).toHaveCount(0);
	await expect(voice.getByTestId("settings-voice-files")).toBeVisible();
	const search = page.getByTestId("settings-search");
	const result = (id: string) =>
		page.locator(`[data-testid="settings-search-result"][data-result-id="${id}"]`);
	await search.fill("Speech language");
	await result("voice-language").click();
	await expect(voice.locator('[data-setting-row="voice-input"]')).toBeFocused();
	await search.fill("Delete voice files");
	await result("voice-files").click();
	await expect(voice.getByTestId("settings-voice-files")).toBeFocused();
	await closeSettings(page);
	await page.getByTestId("chat-input").focus();
	await expect(mic(page)).toHaveCount(0);

	await openSettingsSection(page, "voice");
	await toggle.click();
	await expect(toggle).toHaveAttribute("data-active", "true");
	await voice.getByTestId("settings-voice-delete").click();
	const confirm = page.getByTestId("settings-voice-delete-confirm");
	await expect(confirm).toBeVisible();
	await expect(page.getByTestId("confirm-dialog")).toContainText("Delete voice files?");
	await confirm.click();
	await expect(voice.getByTestId("settings-voice-install")).toBeVisible();
	await expect(voice.getByTestId("settings-voice-status")).toContainText("Not set up");
	await expect(voice.getByTestId("settings-voice-files")).toHaveCount(0);
	expect(existsSync(SPEECH_DIR)).toBe(false);
	await search.fill("Delete voice files");
	await expect(page.getByTestId("settings-search-results")).toContainText("“Delete voice files”");
	await expect(result("voice-files")).toHaveCount(0);
	await search.fill("");

	await voice.getByTestId("settings-voice-shortcut-change").click();
	await expect(page.getByTestId("settings-nav-keyboard")).toHaveAttribute("data-active", "true");
	await closeSettings(page);
	await page.getByTestId("chat-input").focus();
	await expect(composerMic(page)).toHaveAttribute("data-mic-state", "offer");
});
