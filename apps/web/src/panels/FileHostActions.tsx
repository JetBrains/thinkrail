import { useT } from "@thinkrail/locales/react";
import type { ResourceOpenInBrowserProps } from "@thinkrail/resource-renderers";
import { Button } from "@thinkrail/ui/button";
import { selectAllows, useAppStore } from "../store";
import {
	openWithDefaultApp,
	revealInFileManager,
	supportsFsOpenExternally,
} from "./fileTreeActions";
import { useFileManagerReveal } from "./RevealMenuItems";

export function FileHostActions({ workspaceId, path }: ResourceOpenInBrowserProps) {
	const t = useT();
	const reveal = useFileManagerReveal();
	const opens = useAppStore((s) => supportsFsOpenExternally(s.protocolVersion));
	const allowed = useAppStore((s) => selectAllows(s, "fs.openExternally", { workspaceId }));
	const offline = reveal.state === "offline";
	return (
		<>
			{allowed && (opens || offline) ? (
				<Button
					variant="primary"
					data-testid="binary-open-externally"
					disabled={offline}
					onClick={() => openWithDefaultApp(workspaceId, path)}
				>
					{t("viewer.binary.openExternally")}
				</Button>
			) : null}
			{reveal.state === "unsupported" ? null : (
				<Button
					variant="outline"
					data-testid="binary-reveal"
					disabled={offline}
					onClick={() => revealInFileManager(workspaceId, path)}
				>
					{t(reveal.label)}
				</Button>
			)}
		</>
	);
}
