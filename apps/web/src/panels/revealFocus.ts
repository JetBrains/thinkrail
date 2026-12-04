const REVEAL_FRAMES = 60;

export function focusWhenRevealed(find: () => HTMLElement | null | undefined): () => void {
	let frames = REVEAL_FRAMES;
	let frame = 0;
	const attempt = () => {
		const target = find();
		target?.focus({ preventScroll: true });
		if (target && document.activeElement === target) return;
		if (frames-- > 0) frame = requestAnimationFrame(attempt);
	};
	frame = requestAnimationFrame(attempt);
	return () => cancelAnimationFrame(frame);
}
