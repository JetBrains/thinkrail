export function createSessionWatch(
	send: (sessionIds: readonly string[]) => void,
): (sessionId: string) => () => void {
	const watchers = new Map<string, number>();
	let scheduled = false;

	const announce = () => {
		if (scheduled) return;
		scheduled = true;
		queueMicrotask(() => {
			scheduled = false;
			send([...watchers.keys()]);
		});
	};

	return (sessionId) => {
		watchers.set(sessionId, (watchers.get(sessionId) ?? 0) + 1);
		announce();
		let released = false;
		return () => {
			if (released) return;
			released = true;
			const left = (watchers.get(sessionId) ?? 1) - 1;
			if (left > 0) watchers.set(sessionId, left);
			else watchers.delete(sessionId);
			announce();
		};
	};
}
