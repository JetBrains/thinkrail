import { useT } from "@thinkrail/extension-sdk/i18n";
import { resultText, strArg, type ToolRenderProps } from "@thinkrail/extension-sdk/web";

export function claudeMemSummary({ args }: ToolRenderProps): string {
	return strArg(args, "query") || strArg(args, "title") || strArg(args, "anchor");
}

export function ClaudeMemCard({ args, result, status }: ToolRenderProps) {
	const t = useT();
	const query = strArg(args, "query") || strArg(args, "title");
	const output = resultText(result);

	return (
		<div
			data-testid="tool-claude_mem"
			data-status={status}
			className="flex flex-col gap-4 tr-text-metadata text-text-default"
		>
			{query ? <span className="truncate text-primary">{query}</span> : null}
			{status === "running" ? (
				<span className="text-text-muted italic">{t("common.loading")}</span>
			) : output ? (
				<pre className="overflow-auto whitespace-pre-wrap text-text-muted tr-code-text">
					{output}
				</pre>
			) : null}
		</div>
	);
}
