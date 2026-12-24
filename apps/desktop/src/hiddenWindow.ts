export const windowIsHidden = (): boolean => process.env.THINKRAIL_DESKTOP_HIDDEN === "1";

/** A hidden window paints no frames, so its preload runs animation frames on a timer. */
export function withFramesWhileHidden(preloadSource: string, hidden: boolean): string {
	if (!hidden) return preloadSource;
	return `globalThis.requestAnimationFrame = (run) => setTimeout(() => run(performance.now()), 16);
globalThis.cancelAnimationFrame = clearTimeout;
${preloadSource}`;
}
