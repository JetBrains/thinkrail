import { useEffect, useState } from "react";

/** `root`'s width as it resizes (a `ResizeObserver`), unbounded until the first measure. */
export function useWidth(root: HTMLElement | null): number {
	const [width, setWidth] = useState(Number.POSITIVE_INFINITY);
	useEffect(() => {
		if (!root) return;
		const read = () => {
			if (root.clientWidth > 0) setWidth(root.clientWidth);
		};
		read();
		const observer = new ResizeObserver(read);
		observer.observe(root);
		return () => observer.disconnect();
	}, [root]);
	return width;
}
