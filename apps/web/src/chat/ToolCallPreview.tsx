import type { ToolRenderProps } from "@thinkrail/extension-api/web";
import { useT } from "@thinkrail/locales/react";
import { ToolPresentation } from "./ToolPresentation";
import { useToolRenderer } from "./toolRegistry";

/** A recorded call through the tool's registered renderer, without the chat's card, fold or interaction. */
export function ToolCallPreview(props: ToolRenderProps) {
	const Renderer = useToolRenderer(props.toolName);
	const t = useT();
	return (
		<ToolPresentation>
			<Renderer {...props} t={t} />
		</ToolPresentation>
	);
}
