import type { PiBuiltinExtension } from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
import { type Translator, useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import { Switch } from "@thinkrail/ui/switch";
import { cn } from "@thinkrail/ui/utils";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
	focusSettingRow,
	SETTINGS_TAG,
	SettingsGroup,
	SettingsLine,
	SettingsNotice,
	SettingsRow,
} from "@/settingsKit";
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

/** Names each settings file that decides a row once: the user file, the repository's, or both. */
function savedInText(
	t: Translator,
	builtins: readonly PiBuiltinExtension[],
	settingsPath: string,
	projectSettingsPath: string | undefined,
): string {
	const project =
		projectSettingsPath !== undefined && builtins.some((builtin) => builtin.scope === "project");
	const user = builtins.some((builtin) => builtin.scope === "user");
	if (project && user) {
		return t("settings.mcpEngine.savedInBoth", {
			path: settingsPath,
			projectPath: projectSettingsPath,
		});
	}
	return t("settings.mcpEngine.savedIn", {
		path: project ? projectSettingsPath : settingsPath,
	});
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
	/** Where a row a repository entry decides is written. */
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
					{t("settings.mcpEngine.description")}{" "}
					{savedInText(t, builtins, settingsPath, projectSettingsPath)}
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
								<span className="flex flex-col gap-2">
									{builtin.scope === "project" ? (
										<span>
											<span
												data-testid={`builtin-scope-${builtin.name}`}
												className={cn(SETTINGS_TAG, "text-text-muted")}
											>
												{t("settings.packages.scope.project")}
											</span>
										</span>
									) : null}
									{copy ? <span>{t(copy.description)}</span> : null}
									{error ? (
										<SettingsNotice variant="error" testId="package-action-error" className="mt-4">
											{error}
										</SettingsNotice>
									) : null}
								</span>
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

/** A focusable `pi-builtins` landing while `packages.list` is read, so a search jump never times out on it. */
function EngineLoadingRow({ onLeaveFocused }: { onLeaveFocused: () => void }) {
	const t = useT();
	useLayoutEffect(
		() => () => {
			if (document.activeElement?.closest(`[data-setting-row="${LOADING_ROW}"]`)) onLeaveFocused();
		},
		[onLeaveFocused],
	);
	return (
		<SettingsLine rowId={LOADING_ROW} settingId={SETTING.piBuiltins.id} testId="builtins-loading">
			<p className="py-8 text-text-muted tr-text-metadata">{t("settings.mcpEngine.loading")}</p>
		</SettingsLine>
	);
}

const LOADING_ROW = "builtins-loading";

/**
 * The MCP servers page's group of pi's built-in MCP client and tool search, read through `packages.list`.
 * `onMcpChanged` runs whenever the effective MCP client switch changes in that catalog — a click here,
 * another window, the agent — so the page re-reads `mcp.list`, which decides whether it is read-only.
 */
export function McpEngineGroup({ onMcpChanged }: { onMcpChanged?: (() => void) | undefined }) {
	const t = useT();
	const protocolVersion = useAppStore((state) => state.protocolVersion);
	const packagesVersion = useAppStore((state) => state.packagesVersion);
	const disabledPackages = useAppStore((state) => state.disabledPackages);
	const workspaceId = useAppStore(selectActiveRepoWorkspaceId);
	const [attempt, setAttempt] = useState(0);
	const enabled = supportsPiPackages(protocolVersion);
	const packages = usePiPackages({
		enabled,
		workspaceId,
		packagesVersion: packagesVersion + attempt,
		disabledPackages,
		updateCheck: false,
	});
	const { catalog } = packages;
	const mcpOn =
		catalog === "loading" || catalog === "failed"
			? undefined
			: catalog.builtins.find((builtin) => builtin.name === "mcp")?.enabled;
	const seenMcpOn = useRef<boolean | undefined>(undefined);
	useEffect(() => {
		if (mcpOn === undefined) return;
		const previous = seenMcpOn.current;
		seenMcpOn.current = mcpOn;
		if (previous !== undefined && previous !== mcpOn) onMcpChanged?.();
	}, [mcpOn, onMcpChanged]);
	const carryFocus = useRef(false);
	const onLeaveFocused = useCallback(() => {
		carryFocus.current = true;
	}, []);
	useEffect(() => {
		if (catalog === "loading" || !carryFocus.current) return;
		carryFocus.current = false;
		const landing = document.querySelector<HTMLElement>(
			`[data-setting-id="${SETTING.piBuiltins.id}"]`,
		);
		if (landing) focusSettingRow(landing, null);
	}, [catalog]);
	if (!enabled) return null;
	if (catalog === "loading") {
		return (
			<SettingsGroup testId="settings-builtins" title={t("settings.mcpEngine.title")}>
				<EngineLoadingRow onLeaveFocused={onLeaveFocused} />
			</SettingsGroup>
		);
	}
	if (catalog === "failed") {
		return (
			<SettingsGroup testId="settings-builtins" title={t("settings.mcpEngine.title")}>
				<div data-setting-id={SETTING.piBuiltins.id}>
					<SettingsNotice
						variant="error"
						rowId="builtins-failed"
						testId="builtins-failed"
						action={
							<Button
								variant="outline"
								size="s"
								tabIndex={0}
								data-testid="builtins-retry"
								onClick={() => setAttempt((value) => value + 1)}
							>
								{t("common.retry")}
							</Button>
						}
					>
						{t("settings.mcpEngine.loadFailed")}
					</SettingsNotice>
				</div>
			</SettingsGroup>
		);
	}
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
