import { expect, type Locator, type Page } from "@playwright/test";

export interface ChatScrollGeometry {
	scrollTop: number;
	clientHeight: number;
	scrollHeight: number;
	maxScrollTop: number;
	distanceFromStart: number;
	distanceFromEnd: number;
	center: { x: number; y: number };
}

export interface ChatViewportIntersection {
	intersectionHeight: number;
	elementHeight: number;
	viewportHeight: number;
	intersects: boolean;
}

export async function readChatScrollGeometry(chatScroll: Locator): Promise<ChatScrollGeometry> {
	return chatScroll.evaluate((root) => {
		const scroller = root.querySelector<HTMLElement>("[data-virtuoso-scroller]");
		if (!scroller) throw new Error("missing Virtuoso scroller");
		const rect = scroller.getBoundingClientRect();
		const maxScrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
		return {
			scrollTop: scroller.scrollTop,
			clientHeight: scroller.clientHeight,
			scrollHeight: scroller.scrollHeight,
			maxScrollTop,
			distanceFromStart: scroller.scrollTop,
			distanceFromEnd: Math.max(0, maxScrollTop - scroller.scrollTop),
			center: { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 },
		};
	});
}

export async function waitForScrollStability(
	chatScroll: Locator,
	timeoutMs = 5_000,
): Promise<void> {
	await expect(chatScroll).toHaveAttribute("data-scroll-moving", "false", { timeout: timeoutMs });
	await chatScroll.evaluate(async (root) => {
		const scroller = root.querySelector<HTMLElement>("[data-virtuoso-scroller]");
		if (!scroller) throw new Error("missing Virtuoso scroller");
		let previousTop = scroller.scrollTop;
		let previousHeight = scroller.scrollHeight;
		let stableFrames = 0;
		for (let frame = 0; frame < 120; frame += 1) {
			await new Promise(requestAnimationFrame);
			const currentTop = scroller.scrollTop;
			const currentHeight = scroller.scrollHeight;
			stableFrames =
				Math.abs(currentTop - previousTop) <= 0.5 && Math.abs(currentHeight - previousHeight) <= 0.5
					? stableFrames + 1
					: 0;
			if (stableFrames >= 4) return;
			previousTop = currentTop;
			previousHeight = currentHeight;
		}
		throw new Error("chat scroll did not stabilize");
	});
	await expect(chatScroll).toHaveAttribute("data-scroll-moving", "false", { timeout: timeoutMs });
}

export async function clickTranscriptControl(control: Locator): Promise<void> {
	await waitForScrollStability(control.page().getByTestId("chat-scroll").filter({ has: control }));
	await control.click();
}

export async function moveMouseToChatViewport(page: Page, chatScroll: Locator): Promise<void> {
	const { center } = await readChatScrollGeometry(chatScroll);
	await page.mouse.move(center.x, center.y);
}

export async function readViewportMiddleRow(
	chatScroll: Locator,
): Promise<{ id: string; top: number }> {
	return chatScroll.evaluate((root) => {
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
}

export async function readRowTop(chatScroll: Locator, rowId: string): Promise<number> {
	return chatScroll.evaluate((root, id) => {
		const scroller = root.querySelector<HTMLElement>("[data-virtuoso-scroller]");
		const row = [...root.querySelectorAll<HTMLElement>("[data-chat-row-id]")].find(
			(candidate) => candidate.getAttribute("data-chat-row-id") === id,
		);
		if (!scroller || !row) throw new Error(`chat row ${id} left the rendered transcript`);
		return row.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
	}, rowId);
}

export async function readChatViewportIntersection(
	element: Locator,
): Promise<ChatViewportIntersection> {
	return element.evaluate((node) => {
		const scroller = node.closest<HTMLElement>("[data-virtuoso-scroller]");
		if (!scroller) throw new Error("element is not inside a Virtuoso scroller");
		const elementRect = node.getBoundingClientRect();
		const viewportRect = scroller.getBoundingClientRect();
		const intersectionHeight = Math.max(
			0,
			Math.min(elementRect.bottom, viewportRect.bottom) -
				Math.max(elementRect.top, viewportRect.top),
		);
		return {
			intersectionHeight,
			elementHeight: elementRect.height,
			viewportHeight: viewportRect.height,
			intersects: intersectionHeight > 0,
		};
	});
}

export async function readChatViewportCenterOffsets(
	element: Locator,
	frames = 4,
): Promise<number[]> {
	return element.evaluate(async (node, sampleCount) => {
		const scroller = node.closest<HTMLElement>("[data-virtuoso-scroller]");
		if (!scroller) throw new Error("element is not inside a Virtuoso scroller");
		const offsets: number[] = [];
		for (let sample = 0; sample < sampleCount; sample += 1) {
			await new Promise(requestAnimationFrame);
			const elementRect = node.getBoundingClientRect();
			const viewportRect = scroller.getBoundingClientRect();
			offsets.push(
				(elementRect.top + elementRect.bottom - viewportRect.top - viewportRect.bottom) / 2,
			);
		}
		return offsets;
	}, frames);
}

export interface NestedVerticalScrollSurface {
	tag: string;
	testId: string | null;
	overflowY: string;
	clientHeight: number;
	scrollHeight: number;
}

export async function nestedVerticalScrollSurfaces(
	root: Locator,
): Promise<NestedVerticalScrollSurface[]> {
	return root.evaluate((element) =>
		[...element.querySelectorAll<HTMLElement>("*")].flatMap((candidate) => {
			const overflowY = getComputedStyle(candidate).overflowY;
			if (
				!(["auto", "scroll", "overlay"] as string[]).includes(overflowY) ||
				candidate.scrollHeight <= candidate.clientHeight
			) {
				return [];
			}
			return [
				{
					tag: candidate.tagName.toLowerCase(),
					testId: candidate.dataset.testid ?? null,
					overflowY,
					clientHeight: candidate.clientHeight,
					scrollHeight: candidate.scrollHeight,
				},
			];
		}),
	);
}
