const running = new Set<string>();

/** Runs one submit per id at a time, also while the box it came from is closed and opened again; another is ignored. */
export async function submitOnce(id: string, submit: () => Promise<void>): Promise<void> {
	if (running.has(id)) return;
	running.add(id);
	try {
		await submit();
	} finally {
		running.delete(id);
	}
}
