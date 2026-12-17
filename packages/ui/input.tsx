import type * as React from "react";
import { cn } from "./utils";

export type InputSize = "m" | "l" | "hero";

export const fieldChrome =
	"rounded-sm border border-control-border-default bg-control-bg tr-text-ui text-text-default placeholder:text-text-muted focus:border-control-border-active focus-visible:focus-ring disabled:border-control-disabled-border disabled:bg-control-disabled-bg disabled:text-control-disabled-text aria-invalid:border-feedback-error";

const SIZE_CLASS: Record<InputSize, string> = {
	m: "h-24 px-6",
	l: "h-32 px-8",
	hero: "h-48 px-12",
};

export function inputClass(size: InputSize = "l", className?: string): string {
	return cn(fieldChrome, SIZE_CLASS[size], className);
}

export function textareaClass(className?: string): string {
	return cn(fieldChrome, "px-8 py-6", className);
}

export function Input({
	size = "l",
	className,
	...props
}: Omit<React.ComponentProps<"input">, "size"> & { size?: InputSize }) {
	return (
		<input data-slot="input" data-size={size} className={inputClass(size, className)} {...props} />
	);
}
