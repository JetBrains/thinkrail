import { cn } from "@thinkrail/ui/utils";
import { type ReactNode, useEffect, useRef } from "react";

export const INPUT_CLASS =
	"w-full rounded-sm border border-control-border-default bg-control-bg px-12 py-8 tr-text-ui text-text-default transition-colors placeholder:text-text-muted focus-visible:focus-ring focus-visible:border-control-border-active disabled:bg-control-disabled-bg disabled:text-control-disabled-text";

export function TargetPath({
	label,
	path,
	testId,
}: {
	label: string;
	path: string;
	testId: string;
}) {
	return (
		<p className="flex min-w-0 flex-wrap items-baseline gap-x-4 text-text-muted tr-text-metadata">
			<span>{label}</span>
			<code data-testid={testId} className="min-w-0 break-all tr-code-text-small text-text-default">
				{path}
			</code>
		</p>
	);
}

export function Field({ id, label, children }: { id: string; label: string; children: ReactNode }) {
	return (
		<div className="flex flex-col gap-4 tr-text-ui">
			<label htmlFor={id} className="tr-text-emphasis text-text-default">
				{label}
			</label>
			{children}
		</div>
	);
}

export function ScopeOption({
	id,
	testIdPrefix = "template-scope",
	label,
	active,
	disabled,
	onSelect,
}: {
	id: string;
	testIdPrefix?: string;
	label: string;
	active: boolean;
	disabled: boolean;
	onSelect: () => void;
}) {
	return (
		<button
			type="button"
			aria-pressed={active}
			data-testid={`${testIdPrefix}-${id}`}
			data-active={active}
			disabled={disabled}
			onClick={onSelect}
			className={cn(
				"flex-1 rounded-sm border px-12 py-8 text-left tr-text-ui transition-colors focus-visible:focus-ring disabled:cursor-not-allowed disabled:bg-control-disabled-bg disabled:text-control-disabled-text",
				active
					? "border-primary-muted bg-clip-padding bg-primary-subtle text-text-default"
					: "border-border-default text-text-muted hover:bg-control-bg-hovered hover:text-text-default",
			)}
		>
			{label}
		</button>
	);
}

/** Counts openings, so a save answering after its dialog was reopened leaves the new opening alone. */
export function useOpenings(open: boolean) {
	const openings = useRef(0);
	useEffect(() => {
		if (open) openings.current += 1;
	}, [open]);
	return openings;
}
