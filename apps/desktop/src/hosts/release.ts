import type { ChannelRelease } from "@thinkrail/contracts";

const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-[a-z]+\.(\d+))?/;

/** Whether release `a` is older than `b`: by version (a prerelease before its release), then protocol. */
export function olderRelease(a: ChannelRelease, b: ChannelRelease): boolean {
	const parse = (version: string) => {
		const match = VERSION.exec(version);
		if (!match) return null;
		const [, major, minor, patch, pre] = match;
		return [
			Number(major),
			Number(minor),
			Number(patch),
			pre === undefined ? Infinity : Number(pre),
		];
	};
	const left = parse(a.version);
	const right = parse(b.version);
	if (left && right) {
		for (let index = 0; index < left.length; index += 1) {
			const l = left[index] ?? 0;
			const r = right[index] ?? 0;
			if (l !== r) return l < r;
		}
	}
	return a.protocolVersion < b.protocolVersion;
}
