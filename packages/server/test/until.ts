export async function until(
	condition: () => boolean,
	what: string,
	timeoutMs = 5_000,
): Promise<void> {
	const deadline = performance.now() + timeoutMs;
	while (!condition()) {
		if (performance.now() > deadline) throw new Error(`timed out waiting for ${what}`);
		await Bun.sleep(10);
	}
}

export function waitFor(check: () => boolean, timeoutMs = 3_000): Promise<void> {
	return until(check, "the condition", timeoutMs);
}
