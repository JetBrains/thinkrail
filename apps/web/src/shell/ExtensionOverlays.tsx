import type { GlobalOverlayProps } from "@thinkrail/extension-api/web";
import { browserPlatform } from "@thinkrail/ui/keyboard";
import { type ComponentType, useEffect, useState } from "react";
import {
	ExtensionContributionBoundary,
	enabledWebExtensions,
	useWebExtensions,
} from "../extensions";
import { isTextEntryTarget } from "../lib";
import { useAppStore } from "../store";
import {
	claimKeyboard,
	matchExtensionCommand,
	releaseExtensionCommands,
	subscribeExtensionCommands,
} from "./extensionCommands";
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
	useEffect(() => () => releaseExtensionCommands(name), [name]);
	return (
		<Overlay
			isTextEntry={isTextEntryTarget}
			activeLayer={activeLayer}
			platform={platform}
			onCommand={(listener) => subscribeExtensionCommands(name, listener)}
			matchCommand={(event) => matchExtensionCommand(name, event)}
			claimKeyboard={(active) => claimKeyboard(name, active)}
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
