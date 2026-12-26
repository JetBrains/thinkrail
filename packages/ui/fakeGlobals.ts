export function withGlobals<T>(values: Record<string, unknown>, run: () => T): T {
	const saved = Object.keys(values).map(
		(name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
	);
	for (const [name, value] of Object.entries(values)) {
		Object.defineProperty(globalThis, name, { configurable: true, value });
	}
	const restore = () => {
		for (const [name, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, name, descriptor);
			else Reflect.deleteProperty(globalThis, name);
		}
	};
	try {
		const result = run();
		if (!(result instanceof Promise)) {
			restore();
			return result;
		}
		return result.finally(restore) as T;
	} catch (error) {
		restore();
		throw error;
	}
}
