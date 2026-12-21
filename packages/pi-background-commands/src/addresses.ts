const MAX_ADDRESSES = 4;
const MAX_PARTIAL_LINE = 4096;
const CARRY_ON_OVERFLOW = 256;
const ANSI = new RegExp(
	`${String.fromCharCode(27)}(?:\\[[0-9;?]*[ -/]*[@-~]|\\][^${String.fromCharCode(7)}${String.fromCharCode(27)}]*(?:${String.fromCharCode(7)}|${String.fromCharCode(27)}\\\\))`,
	"g",
);
const LOCAL_URL =
	/\b(https?):\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d{1,5})(?!\w)(\/[^\s"'`<>()[\]{}]*)?/gi;
const TRAILING_PUNCTUATION = /[.,;:!?]+$/;

export function localAddresses(text: string): string[] {
	const found: string[] = [];
	for (const match of text.replace(ANSI, "").matchAll(LOCAL_URL)) {
		const port = Number(match[3]);
		if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
		const scheme = (match[1] ?? "http").toLowerCase();
		const printed = (match[2] ?? "").toLowerCase();
		const host = printed === "0.0.0.0" || printed === "[::]" ? "localhost" : printed;
		const path = (match[4] ?? "/").replace(TRAILING_PUNCTUATION, "") || "/";
		found.push(`${scheme}://${host}:${port}${path}`);
	}
	return found;
}

export function addressPort(address: string): number {
	const url = new URL(address);
	return Number(url.port) || (url.protocol === "https:" ? 443 : 80);
}

export class AddressScanner {
	private partial = "";
	private found: string[] = [];

	get addresses(): readonly string[] {
		return this.found;
	}

	feed(text: string): boolean {
		if (this.found.length >= MAX_ADDRESSES || !text) return false;
		const lines = (this.partial + text).split("\n");
		this.partial = lines.pop() ?? "";
		if (this.partial.length > MAX_PARTIAL_LINE) {
			lines.push(this.partial);
			this.partial = this.partial.slice(-CARRY_ON_OVERFLOW);
		}
		let added = false;
		for (const line of lines) {
			for (const address of localAddresses(line)) {
				const port = addressPort(address);
				if (this.found.some((known) => addressPort(known) === port)) continue;
				this.found = [...this.found, address];
				added = true;
				if (this.found.length >= MAX_ADDRESSES) return added;
			}
		}
		return added;
	}
}
