import { useT } from "@thinkrail/locales/react";

export default function ContextRailPane({ sessionId }: { workspaceId: string; sessionId: string }) {
	const t = useT();
	return (
		<div
			data-testid="context-rail-pane"
			data-session-id={sessionId}
			className="flex h-full items-center justify-center p-16 text-text-subtle tr-text-ui"
		>
			{t("common.loading")}
		</div>
	);
}
