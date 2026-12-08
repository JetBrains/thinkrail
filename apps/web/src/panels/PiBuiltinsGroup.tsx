import type { PiBuiltinExtension } from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
import { type Translator, useT } from "@thinkrail/locales/react";
import { Switch } from "@thinkrail/ui/switch";
import { SettingsGroup, SettingsNotice, SettingsRow } from "@/settingsKit";
import { selectActiveRepoWorkspaceId, useAppStore } from "@/store";
import { supportsPiPackages } from "@/transport";
import { SETTING } from "./settingsCatalog";
import { usePiPackages } from "./usePiPackages";

const BUILTIN_COPY: Record<string, { title: MessageKey; description: MessageKey }> = {
	mcp: {
		title: "settings.packages.builtin.mcp.title",
		description: "settings.packages.builtin.mcp.description",
	},
	"tool-search": {
		title: "settings.packages.builtin.tool-search.title",
		description: "settings.packages.builtin.tool-search.description",
	},
};

function builtinTitle(t: Translator, name: string): string {
	const copy = BUILTIN_COPY[name];
	return copy ? t(copy.title) : name;
}

export function PiBuiltinsGroup({
	builtins,
	settingsPath,
	projectSettingsPath,
	busy,
	errors,
	onToggle,
}: {
	builtins: readonly PiBuiltinExtension[];
	settingsPath: string;
	/** Named instead of `settingsPath` when a repository entry decides a built-in. */
	projectSettingsPath?: string | undefined;
	busy: ReadonlySet<string>;
	errors: ReadonlyMap<string, string>;
	onToggle: (builtin: PiBuiltinExtension, enabled: boolean) => void;
}) {
	const t = useT();
	if (builtins.length === 0) return null;
	return (
		<SettingsGroup
			testId="settings-builtins"
			title={t("settings.mcpEngine.title")}
			description={
				<span className="wrap-anywhere">
					{t("settings.mcpEngine.description", {
						path: builtins.some((b) => b.scope === "project")
							? (projectSettingsPath ?? settingsPath)
							: settingsPath,
					})}
				</span>
			}
		>
			<div data-setting-id={SETTING.piBuiltins.id} className="flex flex-col">
				{builtins.map((builtin) => {
					const copy = BUILTIN_COPY[builtin.name];
					const key = `builtin:${builtin.name}`;
					const error = errors.get(key);
					const title = builtinTitle(t, builtin.name);
					return (
						<SettingsRow
							key={builtin.name}
							rowId={key}
							testId={`builtin-row-${builtin.name}`}
							label={title}
							description={
								copy || error ? (
									<span className="flex flex-col gap-2">
										{copy ? <span>{t(copy.description)}</span> : null}
										{error ? (
											<SettingsNotice
												variant="error"
												testId="package-action-error"
												className="mt-4"
											>
												{error}
											</SettingsNotice>
										) : null}
									</span>
								) : undefined
							}
							control={
								<Switch
									checked={builtin.enabled}
									label={t("settings.packages.enable", { name: title })}
									testId={`builtin-toggle-${builtin.name}`}
									tabIndex={0}
									disabled={busy.has(key)}
									onCheckedChange={(enabled) => onToggle(builtin, enabled)}
								/>
							}
							reset={{
								changed: !builtin.enabled,
								disabled: busy.has(key),
								onReset: () => onToggle(builtin, true),
							}}
						/>
					);
				})}
			</div>
		</SettingsGroup>
	);
}

/** The MCP servers page's group of pi's built-in MCP client and tool search, read through `packages.list`. */
export function McpEngineGroup() {
	const protocolVersion = useAppStore((state) => state.protocolVersion);
	const packagesVersion = useAppStore((state) => state.packagesVersion);
	const disabledPackages = useAppStore((state) => state.disabledPackages);
	const workspaceId = useAppStore(selectActiveRepoWorkspaceId);
	const enabled = supportsPiPackages(protocolVersion);
	const packages = usePiPackages({
		enabled,
		workspaceId,
		packagesVersion,
		disabledPackages,
		updateCheck: false,
	});
	const { catalog } = packages;
	if (!enabled || catalog === "loading" || catalog === "failed") return null;
	return (
		<PiBuiltinsGroup
			builtins={catalog.builtins}
			settingsPath={catalog.settingsPath}
			projectSettingsPath={catalog.projectSettingsPath}
			busy={packages.busy}
			errors={packages.errors}
			onToggle={packages.toggleBuiltin}
		/>
	);
}
