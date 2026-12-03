import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { enterDefaultWorkspace, openFixtureProject, openPersistedChat } from "./fixtures/app";
import { moveMouseToChatViewport } from "./fixtures/chatScroll";
import { E2E_FIXTURE_REPO } from "./fixtures/paths";
import { seedWorkspaceSession } from "./fixtures/sessions";
import {
	interceptAppWire,
	playStreamReplay,
	streamedMarkdown,
	textStreamReplay,
} from "./fixtures/streamReplay";

const BASE_TS = 1_700_960_000_000;
const FRAME_GAP_MS = 15;
const STREAM_CHARS = 6_000;
const PIN_TOLERANCE_PX = 2;
const BACKWARD_TOLERANCE_PX = 1;
const MIN_PINNED_SAMPLES = 20;

interface PinSample {
	scrollTop: number;
	viewportHeight: number;
	edge: number | null;
	streaming: boolean;
	following: boolean;
}

interface PinWindow {
	__pinSamples: PinSample[];
}

const installSampler = (page: Page) =>
	page.evaluate(() => {
		const samples: PinSample[] = [];
		(window as unknown as PinWindow).__pinSamples = samples;
		const chat = [...document.querySelectorAll<HTMLElement>('[data-testid="chat-scroll"]')].find(
			(element) => element.offsetParent !== null,
		);
		const scroller = chat?.querySelector<HTMLElement>('[data-testid="virtuoso-scroller"]');
		const list = scroller?.querySelector<HTMLElement>('[data-testid="virtuoso-item-list"]');
		if (!chat || !scroller || !list) throw new Error("The chat transcript is not mounted");
		new ResizeObserver(() => {
			const top = scroller.getBoundingClientRect().top;
			const edge = chat.querySelector<HTMLElement>('[data-testid="chat-stream-edge"]');
			samples.push({
				scrollTop: scroller.scrollTop,
				viewportHeight: scroller.clientHeight,
				edge: edge ? edge.getBoundingClientRect().bottom - top : null,
				streaming: chat.dataset.streaming === "true",
				following: chat.dataset.followState === "following",
			});
		}).observe(list);
	});

const history = (exchanges: number) =>
	Array.from({ length: exchanges }, (_, turn) => [
		{ role: "user" as const, text: `Request ${turn}`, timestamp: BASE_TS + turn * 10_000 },
		{
			role: "assistant" as const,
			text: `Answer ${turn}. `.repeat(40),
			timestamp: BASE_TS + turn * 10_000 + 1_000,
		},
	]).flat();

test("a following reader's streaming edge stays on the pin line after every layout pass", async ({
	page,
}) => {
	const wire = await interceptAppWire(page);
	await openFixtureProject(page);
	const title = "stream pin";
	const seeded = seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name: title,
		messages: history(2),
	});
	await enterDefaultWorkspace(page);
	await openPersistedChat(page, title);
	const chat = page.getByTestId("chat-scroll").filter({ visible: true });
	await expect(chat).toBeVisible();
	await installSampler(page);

	const replay = textStreamReplay(
		seeded.id,
		streamedMarkdown(title, STREAM_CHARS),
		BASE_TS + 100_000,
	);
	await playStreamReplay(wire(), replay, FRAME_GAP_MS);
	await expect(chat).toContainText(replay.finalTail);
	await expect(chat).toHaveAttribute("data-streaming", "false");

	const samples = (await page.evaluate(() => (window as unknown as PinWindow).__pinSamples)).filter(
		(sample) => sample.streaming && sample.following && sample.edge !== null,
	);
	const reached = samples.findIndex(
		(sample) => (sample.edge ?? 0) >= sample.viewportHeight - PIN_TOLERANCE_PX,
	);
	expect(reached, "stream edge reaches the pin line").toBeGreaterThanOrEqual(0);
	const pinned = samples.slice(reached);
	expect(pinned.length).toBeGreaterThanOrEqual(MIN_PINNED_SAMPLES);
	const offLine = pinned.filter(
		(sample) => Math.abs((sample.edge ?? 0) - sample.viewportHeight) > PIN_TOLERANCE_PX,
	);
	expect(offLine, "samples with the edge off the pin line").toEqual([]);
	const backward = pinned.filter(
		(sample, index) =>
			index > 0 && sample.scrollTop < (pinned[index - 1]?.scrollTop ?? 0) - BACKWARD_TOLERANCE_PX,
	);
	expect(backward, "samples where scrollTop moved backward").toEqual([]);
});

test("a reader who wheels up while the edge is pinned detaches and the text under them stays put", async ({
	page,
}) => {
	const wire = await interceptAppWire(page);
	await openFixtureProject(page);
	const title = "stream detach";
	const seeded = seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name: title,
		messages: history(2),
	});
	await enterDefaultWorkspace(page);
	await openPersistedChat(page, title);
	const chat = page.getByTestId("chat-scroll").filter({ visible: true });
	await expect(chat).toBeVisible();

	const replay = textStreamReplay(
		seeded.id,
		streamedMarkdown(title, STREAM_CHARS),
		BASE_TS + 100_000,
	);
	const streaming = playStreamReplay(wire(), replay, FRAME_GAP_MS);
	await expect
		.poll(() =>
			chat.evaluate((root) => {
				const scroller = root.querySelector<HTMLElement>("[data-virtuoso-scroller]");
				return scroller !== null && scroller.scrollHeight > scroller.clientHeight + 300;
			}),
		)
		.toBe(true);
	await expect(chat).toHaveAttribute("data-follow-state", "following");

	await moveMouseToChatViewport(page, chat);
	for (let notch = 0; notch < 4; notch += 1) await page.mouse.wheel(0, -150);
	await expect(chat).toHaveAttribute("data-follow-state", "detached");
	await expect(chat).toHaveAttribute("data-streaming", "true");
	await chat.evaluate(
		(root) =>
			new Promise<void>((resolve) => {
				const scroller = root.querySelector<HTMLElement>("[data-virtuoso-scroller]");
				if (!scroller) throw new Error("missing Virtuoso scroller");
				let last = scroller.scrollTop;
				let still = 0;
				const frame = () => {
					still = scroller.scrollTop === last ? still + 1 : 0;
					last = scroller.scrollTop;
					if (still >= 3) resolve();
					else requestAnimationFrame(frame);
				};
				requestAnimationFrame(frame);
			}),
	);
	const anchor = await chat.evaluate((root) => {
		const scroller = root.querySelector<HTMLElement>("[data-virtuoso-scroller]");
		if (!scroller) throw new Error("missing Virtuoso scroller");
		const viewport = scroller.getBoundingClientRect();
		const middle = viewport.top + viewport.height / 2;
		const row = [...root.querySelectorAll<HTMLElement>("[data-chat-row-id]")].find((candidate) => {
			const rect = candidate.getBoundingClientRect();
			return rect.top <= middle && rect.bottom >= middle;
		});
		const id = row?.getAttribute("data-chat-row-id");
		if (!row || !id) throw new Error("no chat row intersects the viewport middle");
		return { id, top: row.getBoundingClientRect().top - viewport.top };
	});

	await streaming;
	await expect(chat).toContainText(replay.finalTail);
	await expect(chat).toHaveAttribute("data-streaming", "false");
	await expect(chat).toHaveAttribute("data-follow-state", "detached");
	const settledTop = await chat.evaluate((root, rowId) => {
		const scroller = root.querySelector<HTMLElement>("[data-virtuoso-scroller]");
		const row = [...root.querySelectorAll<HTMLElement>("[data-chat-row-id]")].find(
			(candidate) => candidate.getAttribute("data-chat-row-id") === rowId,
		);
		if (!scroller || !row) throw new Error(`chat row ${rowId} left the rendered transcript`);
		return row.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
	}, anchor.id);
	expect(Math.abs(settledTop - anchor.top)).toBeLessThanOrEqual(PIN_TOLERANCE_PX);
});

test("a reader scrolling up through a streaming answer is never pushed back toward the latest edge", async ({
	page,
}) => {
	const notches = 40;
	const notchPx = 30;
	const wire = await interceptAppWire(page);
	await openFixtureProject(page);
	const title = "stream upward";
	const seeded = seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name: title,
		messages: history(20),
	});
	await enterDefaultWorkspace(page);
	await openPersistedChat(page, title);
	const chat = page.getByTestId("chat-scroll").filter({ visible: true });
	await expect(chat).toBeVisible();

	const replay = textStreamReplay(seeded.id, streamedMarkdown(title, 20_000), BASE_TS + 200_000);
	const streaming = playStreamReplay(wire(), replay, FRAME_GAP_MS);
	await expect
		.poll(() =>
			chat.evaluate((root) => {
				const rows = root.querySelectorAll<HTMLElement>("[data-chat-row-id]");
				return rows[rows.length - 1]?.getBoundingClientRect().height ?? 0;
			}),
		)
		.toBeGreaterThan(1_200);
	await expect(chat).toHaveAttribute("data-follow-state", "following");
	await expect(chat.locator('[data-chat-row-index="0"]')).toHaveCount(0);

	await chat.evaluate((root) => {
		const scroller = root.querySelector<HTMLElement>("[data-virtuoso-scroller]");
		if (!scroller) throw new Error("missing Virtuoso scroller");
		const samples: Array<{ detached: boolean; shift: number }> = [];
		(window as unknown as { __upwardSamples: typeof samples }).__upwardSamples = samples;
		let previous = new Map<string, number>();
		const channel = new MessageChannel();
		channel.port1.onmessage = () => {
			const viewport = scroller.getBoundingClientRect();
			const current = new Map<string, number>();
			for (const row of root.querySelectorAll<HTMLElement>("[data-chat-row-id]")) {
				const rect = row.getBoundingClientRect();
				if (rect.bottom <= viewport.top || rect.top >= viewport.bottom) continue;
				current.set(row.dataset.chatRowId ?? "", rect.top - viewport.top);
			}
			const shifts = [...current]
				.flatMap(([id, top]) => {
					const before = previous.get(id);
					return before === undefined ? [] : [top - before];
				})
				.sort((left, right) => left - right);
			const median = shifts[Math.floor(shifts.length / 2)];
			if (median !== undefined) {
				samples.push({ detached: root.dataset.followState === "detached", shift: median });
			}
			previous = current;
			if (root.dataset.upwardRecorderStopped !== "true") {
				requestAnimationFrame(() => channel.port2.postMessage("measure"));
			}
		};
		requestAnimationFrame(() => channel.port2.postMessage("measure"));
	});

	await moveMouseToChatViewport(page, chat);
	for (let notch = 0; notch < notches; notch += 1) {
		await page.mouse.wheel(0, -notchPx);
		await page.waitForTimeout(70);
	}
	await page.waitForTimeout(300);
	await expect(chat).toHaveAttribute("data-streaming", "true");
	const samples = await chat.evaluate((root) => {
		root.dataset.upwardRecorderStopped = "true";
		return (window as unknown as { __upwardSamples: Array<{ detached: boolean; shift: number }> })
			.__upwardSamples;
	});
	const detachedAt = samples.findIndex((sample) => sample.detached);
	expect(detachedAt, "the wheel detached the reader").toBeGreaterThanOrEqual(0);
	const reading = samples.slice(detachedAt).map((sample) => sample.shift);
	expect(
		reading.filter((shift) => shift < -BACKWARD_TOLERANCE_PX),
		"frames where visible content moved toward the latest edge",
	).toEqual([]);
	const moved = reading.reduce((total, shift) => total + shift, 0);
	expect(moved).toBeGreaterThanOrEqual((notches - 2) * notchPx);
	expect(moved).toBeLessThanOrEqual(notches * notchPx + 20);

	await streaming;
});

test("a wheel that follows a motionless one moves the reader by its notch, without the pin catching up first", async ({
	page,
}) => {
	const wire = await interceptAppWire(page);
	await openFixtureProject(page);
	const title = "stream second wheel";
	const seeded = seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name: title,
		messages: history(20),
	});
	await enterDefaultWorkspace(page);
	await openPersistedChat(page, title);
	const chat = page.getByTestId("chat-scroll").filter({ visible: true });
	await expect(chat).toBeVisible();

	const replay = textStreamReplay(seeded.id, streamedMarkdown(title, 12_000), BASE_TS + 300_000);
	const streaming = playStreamReplay(wire(), replay, FRAME_GAP_MS);
	await expect
		.poll(() =>
			chat.evaluate((root) => {
				const rows = root.querySelectorAll<HTMLElement>("[data-chat-row-id]");
				return rows[rows.length - 1]?.getBoundingClientRect().height ?? 0;
			}),
		)
		.toBeGreaterThan(1_200);
	await expect(chat).toHaveAttribute("data-follow-state", "following");

	await chat.evaluate((root) => {
		const scroller = root.querySelector<HTMLElement>("[data-virtuoso-scroller]");
		if (!scroller) throw new Error("missing Virtuoso scroller");
		scroller.dispatchEvent(
			new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -100 }),
		);
	});
	await page.waitForTimeout(400);
	await expect(chat).toHaveAttribute("data-follow-state", "following");
	await chat.evaluate((root) => {
		const scroller = root.querySelector<HTMLElement>("[data-virtuoso-scroller]");
		if (!scroller) throw new Error("missing Virtuoso scroller");
		const shifts: number[] = [];
		(window as unknown as { __secondWheelShifts: number[] }).__secondWheelShifts = shifts;
		let previous = new Map<string, number>();
		const channel = new MessageChannel();
		channel.port1.onmessage = () => {
			const viewport = scroller.getBoundingClientRect();
			const current = new Map<string, number>();
			for (const row of root.querySelectorAll<HTMLElement>("[data-chat-row-id]")) {
				const rect = row.getBoundingClientRect();
				if (rect.bottom <= viewport.top || rect.top >= viewport.bottom) continue;
				current.set(row.dataset.chatRowId ?? "", rect.top - viewport.top);
			}
			const moved = [...current]
				.flatMap(([id, top]) => {
					const before = previous.get(id);
					return before === undefined ? [] : [top - before];
				})
				.sort((left, right) => left - right);
			const median = moved[Math.floor(moved.length / 2)];
			if (median !== undefined) shifts.push(median);
			previous = current;
			if (root.dataset.secondWheelRecorderStopped !== "true") {
				requestAnimationFrame(() => channel.port2.postMessage("measure"));
			}
		};
		channel.port2.postMessage("measure");
	});
	await moveMouseToChatViewport(page, chat);
	await page.mouse.wheel(0, -100);
	await expect(chat).toHaveAttribute("data-follow-state", "detached");
	await page.waitForTimeout(300);
	await expect(chat).toHaveAttribute("data-streaming", "true");
	const shifts = await chat.evaluate((root) => {
		root.dataset.secondWheelRecorderStopped = "true";
		return (window as unknown as { __secondWheelShifts: number[] }).__secondWheelShifts;
	});
	expect(
		shifts.filter((shift) => shift < -BACKWARD_TOLERANCE_PX),
		"frames where visible content moved toward the latest edge",
	).toEqual([]);
	const moved = shifts.reduce((total, shift) => total + shift, 0);
	expect(Math.abs(moved - 100)).toBeLessThanOrEqual(PIN_TOLERANCE_PX);

	await streaming;
});

const MOCKUP = ".thinkrail/context/mockups/tall.html";
const MOCKUP_FRAME = '[data-testid="tool-card"][data-tool="visualize"] iframe';
const tallMockup = (script = "") =>
	`<!doctype html><html><body>${Array.from({ length: 80 }, (_, line) => `<p>Mock line ${line}</p>`).join("")}<input data-testid="far-input">${script}</body></html>`;

/** A visualize card on `html`, its frame shown in `view`, with an answer streaming below it. */
async function streamBelowMockup(
	page: Page,
	name: string,
	html: string,
	view: "interactive" | "static",
) {
	await page.setViewportSize({ width: 1280, height: 1100 });
	mkdirSync(join(E2E_FIXTURE_REPO, ".thinkrail/context/mockups"), { recursive: true });
	writeFileSync(join(E2E_FIXTURE_REPO, MOCKUP), html);
	const wire = await interceptAppWire(page);
	await openFixtureProject(page);
	const args = { type: "file", title: "Tall mockup", path: MOCKUP };
	const seeded = seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name,
		messages: [
			...history(6),
			{ role: "user", text: "Show the mockup.", timestamp: BASE_TS + 400_000 },
			{
				role: "assistant",
				content: [{ type: "toolCall", id: "visualize-1", name: "visualize", arguments: args }],
				stopReason: "toolUse",
				timestamp: BASE_TS + 401_000,
			},
			{
				role: "toolResult",
				toolCallId: "visualize-1",
				toolName: "visualize",
				content: [{ type: "text", text: "Visualization complete." }],
				details: args,
				isError: false,
				timestamp: BASE_TS + 402_000,
			},
		],
	});
	await enterDefaultWorkspace(page);
	await openPersistedChat(page, name);
	const chat = page.getByTestId("chat-scroll").filter({ visible: true });
	const card = chat.locator('[data-testid="tool-card"][data-tool="visualize"]');
	if (view === "static") await card.getByTestId("view-toggle-html").click();
	await expect(
		card.getByTestId(view === "static" ? "view-toggle-html" : "view-toggle-html-interactive"),
	).toHaveAttribute("data-active", "true");
	const inner = page.frameLocator(MOCKUP_FRAME);
	await expect(inner.getByText("Mock line 79")).toHaveCount(1);
	const replay = textStreamReplay(seeded.id, streamedMarkdown(name, 3_000), BASE_TS + 500_000);
	const streaming = playStreamReplay(wire(), replay, 150);
	await expect(chat).toHaveAttribute("data-streaming", "true");
	const frame = chat.locator(MOCKUP_FRAME);
	return {
		chat,
		inner,
		streaming,
		scrollTop: () =>
			chat.evaluate(
				(root) => root.querySelector<HTMLElement>("[data-virtuoso-scroller]")?.scrollTop ?? 0,
			),
		overFrame: async () => {
			const box = await frame.boundingBox();
			const transcript = await chat.locator("[data-virtuoso-scroller]").boundingBox();
			if (!box || !transcript) throw new Error("the frame or the transcript is not laid out");
			const top = Math.max(box.y, transcript.y);
			const bottom = Math.min(box.y + box.height, transcript.y + transcript.height);
			await page.mouse.move(box.x + box.width / 4, (top + bottom) / 2);
		},
	};
}

for (const view of ["interactive", "static"] as const) {
	test(`a wheel chained out of an embedded ${view} frame scrolls a following reader up and detaches`, async ({
		page,
	}) => {
		test.setTimeout(60_000);
		try {
			const { chat, inner, streaming, scrollTop, overFrame } = await streamBelowMockup(
				page,
				`frame chain ${view}`,
				tallMockup(),
				view,
			);
			const innerScroll = () => inner.locator("body").evaluate(() => window.scrollY);
			await overFrame();
			await page.mouse.wheel(0, 180);
			await expect.poll(innerScroll).toBe(180);
			await expect(chat).toHaveAttribute("data-follow-state", "following");
			for (let notch = 0; notch < 3; notch += 1) {
				await overFrame();
				await page.mouse.wheel(0, -60);
				await page.waitForTimeout(150);
			}
			await expect.poll(innerScroll).toBe(0);
			await expect(chat).toHaveAttribute("data-follow-state", "following");

			const before = await scrollTop();
			for (let notch = 0; notch < 3; notch += 1) {
				await overFrame();
				await page.mouse.wheel(0, -60);
				await page.waitForTimeout(150);
			}
			await expect(chat).toHaveAttribute("data-follow-state", "detached");
			await expect(chat).toHaveAttribute("data-streaming", "true");
			expect(before - (await scrollTop())).toBeGreaterThanOrEqual(120);
			await streaming;
		} finally {
			rmSync(join(E2E_FIXTURE_REPO, ".thinkrail"), { recursive: true, force: true });
		}
	});
}

test("a frame script that moves focus never detaches a following reader", async ({ page }) => {
	test.setTimeout(60_000);
	try {
		const { chat, inner, streaming, scrollTop } = await streamBelowMockup(
			page,
			"frame focus",
			tallMockup(
				`<script>setTimeout(() => setInterval(() => { const input = document.querySelector("[data-testid=far-input]"); input.blur(); window.scrollTo(0, 0); input.focus(); }, 400), 3000);</script>`,
			),
			"interactive",
		);
		await expect
			.poll(
				() =>
					inner
						.locator("[data-testid=far-input]")
						.evaluate((input) => input === document.activeElement),
				{
					timeout: 10_000,
				},
			)
			.toBe(true);
		let highest = await scrollTop();
		for (let check = 0; check < 10; check += 1) {
			await page.waitForTimeout(200);
			await expect(chat).toHaveAttribute("data-follow-state", "following");
			const top = await scrollTop();
			expect(top).toBeGreaterThanOrEqual(highest - 1);
			highest = Math.max(highest, top);
		}
		await expect(chat).toHaveAttribute("data-streaming", "true");
		await streaming;
	} finally {
		rmSync(join(E2E_FIXTURE_REPO, ".thinkrail"), { recursive: true, force: true });
	}
});
