import type { GlobalOverlayProps } from "@thinkrail/extension-api/web";
import { browserPlatform } from "@thinkrail/ui/keyboard";
import { type ComponentType, useLayoutEffect, useState } from "react";
import {
	ExtensionContributionBoundary,
	enabledWebExtensions,
	useWebExtensions,
} from "../extensions";
import { isTextEntryTarget } from "../lib";
import { useAppStore } from "../store";
import { createOverlayCommands, matchExtensionCommand } from "./extensionCommands";
import { activeLayer } from "./shortcutLayers";

function ExtensionOverlay({
	name,
	Overlay,
	platform,
}: {
	name: string;
	Overlay: ComponentType<GlobalOverlayProps>;
	platform: string;
}) {
	const [commands] = useState(() => createOverlayCommands(name));
	useLayoutEffect(commands.mount, [commands]);
	return (
		<Overlay
			isTextEntry={isTextEntryTarget}
			activeLayer={activeLayer}
			platform={platform}
			onCommand={commands.onCommand}
			matchCommand={(event) => matchExtensionCommand(name, event)}
			claimKeyboard={commands.claimKeyboard}
		/>
	);
}

export function ExtensionOverlays() {
	const disabled = useAppStore((state) => state.disabledExtensions);
	const [platform] = useState(browserPlatform);
	return enabledWebExtensions(disabled, useWebExtensions()).map(
		({ name, globalOverlay, generation }) =>
			globalOverlay ? (
				<ExtensionContributionBoundary
					key={`${name}:${generation ?? 0}`}
					reportId="extension-overlay"
				>
					<ExtensionOverlay name={name} Overlay={globalOverlay} platform={platform} />
				</ExtensionContributionBoundary>
			) : null,
	);
}
