export async function withEnv<T>(
	vars: Record<string, string | undefined>,
	run: () => T | Promise<T>,
): Promise<Awaited<T>> {
	const saved = Object.keys(vars).map((key) => [key, process.env[key]] as const);
	const apply = (entries: ReadonlyArray<readonly [string, string | undefined]>) => {
		for (const [key, value] of entries) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	};
	apply(Object.entries(vars));
	try {
		return await run();
	} finally {
		apply(saved);
	}
}
