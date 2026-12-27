import { type Page, test } from "@playwright/test";
import { attachRenderProfiler, detachRenderProfiler, type RenderProfile } from "./renderProfiler";

export function renders(profile: RenderProfile, component: string): number {
	return profile.components[component]?.renders ?? 0;
}

export async function nextFrames(page: Page, count = 2): Promise<void> {
	await page.evaluate(async (frames) => {
		for (let frame = 0; frame < frames; frame += 1) await new Promise(requestAnimationFrame);
	}, count);
}

/** Attaches the render profiler around every test of the calling file. */
export function profileEveryTest(subtreeRoots: Record<string, string[]> = {}): void {
	test.beforeEach(async ({ page, baseURL }) => {
		if (!baseURL) throw new Error("render profiling needs a baseURL");
		await attachRenderProfiler(page, baseURL, subtreeRoots);
	});
	test.afterEach(async ({ page }) => {
		await detachRenderProfiler(page);
	});
}
