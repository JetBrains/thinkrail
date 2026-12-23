import { Collapsible, useOptionalResourceHost } from "@thinkrail/extension-sdk/resources";
import type { ToolStatus } from "@thinkrail/extension-sdk/web";

export function WebResultBody({
	id,
	output,
	status,
	runningLabel,
	emptyLabel,
}: {
	id: string;
	output: string;
	status: ToolStatus;
	runningLabel: string;
	emptyLabel: string;
}) {
	const Markdown = useOptionalResourceHost()?.markdown;
	if (status === "running") {
		return <span className="text-text-muted tr-text-metadata">{runningLabel}</span>;
	}
	if (status === "error") {
		return <pre className="overflow-auto px-8 py-4 text-feedback-error tr-code-text">{output}</pre>;
	}
	if (!output) {
		return <span className="text-text-muted tr-text-metadata italic">{emptyLabel}</span>;
	}
	return (
		<Collapsible id={id} text={output}>
			{Markdown ? (
				<Markdown text={output} />
			) : (
				<pre className="whitespace-pre-wrap tr-text-ui text-text-default">{output}</pre>
			)}
		</Collapsible>
	);
}
