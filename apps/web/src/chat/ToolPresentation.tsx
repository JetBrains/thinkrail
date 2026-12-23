import { ToolPresentationProvider } from "@thinkrail/resource-renderers";
import type { ReactNode } from "react";
import { Collapsible, countLines } from "./tools/Collapsible";
import { ToolFileLink } from "./tools/ToolFileLink";

const presentation = {
	ToolFileLink,
	Collapsible({ id, text, children }: { id: string; text: string; children: ReactNode }) {
		return (
			<Collapsible id={id} lines={countLines(text)}>
				{children}
			</Collapsible>
		);
	},
};

export function ToolPresentation({ children }: { children: ReactNode }) {
	return <ToolPresentationProvider value={presentation}>{children}</ToolPresentationProvider>;
}
