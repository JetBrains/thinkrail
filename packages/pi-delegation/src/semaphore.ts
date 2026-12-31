export function assertSlots(slots: number): void {
	if (!Number.isInteger(slots) || slots < 1) {
		throw new Error(`Semaphore slots must be a positive integer, got ${slots}`);
	}
}

export class Semaphore {
	private readonly waiters: Array<() => void> = [];
	private size: number;
	private inUse = 0;

	constructor(slots: number) {
		assertSlots(slots);
		this.size = slots;
	}

	get slots(): number {
		return this.size;
	}

	get running(): number {
		return this.inUse;
	}

	resize(slots: number): void {
		assertSlots(slots);
		this.size = slots;
		this.drain();
	}

	acquire(): Promise<() => void> {
		return new Promise((resolve) => {
			this.waiters.push(() => resolve(this.grant()));
			this.drain();
		});
	}

	tryAcquire(): (() => void) | undefined {
		if (this.waiters.length > 0 || this.inUse >= this.size) return undefined;
		return this.grant();
	}

	private grant(): () => void {
		this.inUse++;
		let released = false;
		return () => {
			if (released) return;
			released = true;
			this.inUse--;
			this.drain();
		};
	}

	private drain(): void {
		while (this.inUse < this.size) {
			const next = this.waiters.shift();
			if (!next) return;
			next();
		}
	}
}
