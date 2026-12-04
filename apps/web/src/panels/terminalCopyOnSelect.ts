const SELECTION_SETTLE_MS = 150;

export function createTerminalCopyOnSelect({
	getSelection,
	enabled,
	copy,
	onCopyFailed,
}: {
	getSelection: () => string;
	enabled: () => boolean;
	copy: (text: string) => Promise<boolean>;
	onCopyFailed: () => void;
}) {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let selecting = false;
	let pending = false;
	let disposed = false;
	let contextMenu: ReturnType<typeof setTimeout> | undefined;
	let reportedFailure = false;
	const clearTimer = () => {
		clearTimeout(timer);
		timer = undefined;
	};
	const cancelPending = () => {
		clearTimer();
		pending = false;
	};
	const schedule = () => {
		clearTimer();
		if (disposed || selecting || !pending) return;
		timer = setTimeout(() => {
			timer = undefined;
			pending = false;
			if (!enabled()) return;
			const selection = getSelection();
			if (!selection) return;
			void copy(selection).then((copied) => {
				if (copied || reportedFailure || disposed) return;
				reportedFailure = true;
				onCopyFailed();
			});
		}, SELECTION_SETTLE_MS);
	};

	return {
		selectionChanged() {
			if (contextMenu !== undefined) {
				cancelPending();
				return;
			}
			pending = enabled() && getSelection().length > 0;
			schedule();
		},
		startSelection() {
			selecting = true;
			clearTimer();
		},
		endSelection() {
			selecting = false;
			schedule();
		},
		openContextMenu() {
			clearTimeout(contextMenu);
			contextMenu = setTimeout(() => {
				contextMenu = undefined;
			}, 0);
		},
		cancel() {
			selecting = false;
			cancelPending();
		},
		dispose() {
			disposed = true;
			cancelPending();
			clearTimeout(contextMenu);
		},
	};
}
