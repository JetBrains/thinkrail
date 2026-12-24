import type * as React from "react";
import { fieldChrome } from "./input";
import { cn } from "./utils";

export function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
	return (
		<textarea
			className={cn(
				fieldChrome,
				"w-full resize-none px-12 py-8 tr-text-writing transition-colors",
				className,
			)}
			{...props}
		/>
	);
}
