import { isImeComposing, twinArrow } from "@thinkrail/ui/keyboard";
import { useLocalKeys } from "@thinkrail/ui/local-keys";
import { cn } from "@thinkrail/ui/utils";
import {
	type KeyboardEvent,
	type ReactNode,
	type PointerEvent as ReactPointerEvent,
	type Ref,
	useEffect,
	useInsertionEffect,
	useRef,
} from "react";
import { LOCAL_KEY_DEFAULTS } from "../keybindings";

const RANGE_INPUT =
	"absolute inset-0 h-24 w-full cursor-pointer appearance-none bg-transparent focus-visible:outline-none disabled:cursor-default [&::-moz-range-thumb]:size-16 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-2 [&::-moz-range-thumb]:border-border-default [&::-moz-range-thumb]:bg-primary [&::-moz-range-thumb]:shadow-sm [&::-moz-range-track]:bg-transparent [&::-webkit-slider-runnable-track]:bg-transparent [&::-webkit-slider-thumb]:size-16 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-border-default [&::-webkit-slider-thumb]:bg-primary [&::-webkit-slider-thumb]:shadow-sm focus-visible:[&::-moz-range-thumb]:focus-ring focus-visible:[&::-webkit-slider-thumb]:focus-ring";

const SLIDER_STEPS: Readonly<Record<string, 1 | -1>> = { ArrowLeft: -1, ArrowRight: 1 };
const SLIDER_PAGES: Readonly<Record<string, 1 | -1>> = { PageDown: -1, PageUp: 1 };

export function sliderPage(min: number, max: number, step: number): number {
	return Math.max(step, Math.round((max - min) / 10 / step) * step);
}

export function SettingsRangeTrack({
	steps,
	filled,
	marker,
	children,
}: {
	steps: readonly number[];
	filled: (start: number) => boolean;
	marker?: number | undefined;
	children: ReactNode;
}) {
	return (
		<div className="relative h-24 rounded-sm has-[:focus-visible]:focus-ring-editing">
			<div className="absolute inset-x-0 top-1/2 flex h-4 -translate-y-1/2 overflow-hidden rounded-full bg-control-bg">
				{steps.map((start) => (
					<span
						key={start}
						className={cn(
							"h-full flex-1",
							filled(start) ? "bg-primary" : "bg-control-bg",
							start === marker && "border-border-default border-l-2",
						)}
					/>
				))}
			</div>
			{children}
		</div>
	);
}

export function sliderStep(value: number, min: number, max: number, step: number, delta: 1 | -1) {
	const next = Math.min(max, Math.max(min, value + delta * step));
	return next === value ? null : next;
}

export function revealNextFrame(input: HTMLElement | null): void {
	requestAnimationFrame(() => input?.scrollIntoView({ block: "nearest", inline: "nearest" }));
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null): void {
	if (typeof ref === "function") ref(value);
	else if (ref) ref.current = value;
}

export interface SettingsSliderProps {
	label: string;
	valueText?: string | undefined;
	value: number;
	min: number;
	max: number;
	step?: number;
	marker?: number | undefined;
	disabled?: boolean;
	testId?: string;
	inputRef?: Ref<HTMLInputElement>;
	onChange: (value: number) => void;
	onCommit: () => void;
	onCancel?: () => void;
}

export function SettingsSlider({
	label,
	valueText,
	value,
	min,
	max,
	step = 1,
	marker,
	disabled = false,
	testId,
	inputRef,
	onChange,
	onCommit,
	onCancel,
}: SettingsSliderProps) {
	const keys = useLocalKeys("settings", LOCAL_KEY_DEFAULTS.settings);
	const steps = Array.from({ length: Math.round((max - min) / step) }, (_, i) => min + i * step);
	const low = Math.min(value, marker ?? min);
	const high = Math.max(value, marker ?? min);
	const drag = useRef<(() => void) | null>(null);
	const latest = useRef({ onCommit, onCancel });
	useInsertionEffect(() => {
		latest.current = { onCommit, onCancel };
	});
	const endDrag = (release: boolean) => {
		drag.current?.();
		drag.current = null;
		if (release) latest.current.onCommit();
		else latest.current.onCancel?.();
	};
	useEffect(() => () => drag.current?.(), []);
	const track = (owns: (event: PointerEvent) => boolean) => {
		if (drag.current) return;
		const up = (event: PointerEvent) => {
			if (owns(event)) endDrag(true);
		};
		const drop = (event: PointerEvent) => {
			if (owns(event)) endDrag(false);
		};
		const abandon = () => endDrag(false);
		window.addEventListener("pointerup", up, true);
		window.addEventListener("pointercancel", drop, true);
		window.addEventListener("blur", abandon);
		drag.current = () => {
			window.removeEventListener("pointerup", up, true);
			window.removeEventListener("pointercancel", drop, true);
			window.removeEventListener("blur", abandon);
		};
	};
	const startPointerDrag = (event: ReactPointerEvent<HTMLInputElement>) => {
		const pointerId = event.pointerId;
		track((ended) => ended.pointerId === pointerId);
	};
	const startMouseDrag = () => track((ended) => ended.pointerType === "mouse");
	const attach = (node: HTMLInputElement | null) => {
		assignRef(inputRef, node);
		if (!node) return;
		const settle = () => {
			if (!drag.current) latest.current.onCommit();
		};
		node.addEventListener("change", settle);
		return () => {
			node.removeEventListener("change", settle);
			assignRef(inputRef, null);
		};
	};

	const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
		if (event.defaultPrevented || isImeComposing(event.nativeEvent)) return;
		const twin = twinArrow(keys.match(event.nativeEvent));
		const plain = !(event.altKey || event.ctrlKey || event.metaKey || event.shiftKey);
		const key = twin ?? (plain ? event.key : null);
		const page = key === null ? undefined : SLIDER_PAGES[key];
		const delta = key === null ? undefined : (SLIDER_STEPS[key] ?? page);
		if (delta === undefined) return;
		const amount = page === undefined ? step : sliderPage(min, max, step);
		const next = sliderStep(value, min, max, amount, delta);
		if (next === null) return;
		event.preventDefault();
		onChange(next);
		revealNextFrame(event.currentTarget);
	};

	return (
		<SettingsRangeTrack
			steps={steps}
			filled={(start) => start >= low && start < high}
			marker={marker}
		>
			<input
				ref={attach}
				type="range"
				tabIndex={0}
				min={min}
				max={max}
				step={step}
				value={value}
				disabled={disabled}
				aria-label={label}
				aria-valuetext={valueText}
				data-testid={testId}
				className={RANGE_INPUT}
				onChange={(event) => onChange(Number(event.currentTarget.value))}
				onKeyDown={onKeyDown}
				onKeyUp={() => {
					if (!drag.current) onCommit();
				}}
				onPointerDown={startPointerDrag}
				onMouseDown={startMouseDrag}
				onBlur={() => {
					if (!drag.current) onCommit();
				}}
			/>
		</SettingsRangeTrack>
	);
}

export function sliderOffsetLabel(value: number, defaultLabel: string): string {
	return value === 0 ? defaultLabel : value > 0 ? `+${value}` : `−${-value}`;
}

export interface SettingsSliderScaleProps {
	lowLabel: string;
	highLabel: string;
	valueText: string;
	reservedTexts: readonly string[];
	valueTestId?: string;
	children: ReactNode;
}

export function SettingsSliderScale({
	lowLabel,
	highLabel,
	valueText,
	reservedTexts,
	valueTestId,
	children,
}: SettingsSliderScaleProps) {
	return (
		<div className="flex flex-wrap items-center justify-end gap-x-8 gap-y-4 text-text-muted tr-text-metadata">
			<div className="grid min-w-0 grow grid-cols-[auto_minmax(--spacing(96),1fr)_auto] items-center gap-8">
				<span className="wrap-anywhere hyphens-auto">{lowLabel}</span>
				<div className="min-w-0">{children}</div>
				<span className="wrap-anywhere hyphens-auto">{highLabel}</span>
			</div>
			<span className="grid shrink-0 justify-items-end text-text-default tr-text-ui">
				{reservedTexts.map((text) => (
					<span key={text} aria-hidden="true" className="invisible col-start-1 row-start-1">
						{text}
					</span>
				))}
				<span data-testid={valueTestId} className="col-start-1 row-start-1">
					{valueText}
				</span>
			</span>
		</div>
	);
}
