export const FRAME_INPUT_EVENT = "thinkrail:frame-input";

export interface FrameInputDetail {
	deltaY: number;
}

export function announceFrameInput(frame: HTMLIFrameElement, deltaY: number): void {
	frame.dispatchEvent(
		new CustomEvent<FrameInputDetail>(FRAME_INPUT_EVENT, { bubbles: true, detail: { deltaY } }),
	);
}
