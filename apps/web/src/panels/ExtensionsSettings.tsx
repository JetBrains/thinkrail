import { RiArrowRightSLine } from "@remixicon/react";
import { useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import { LoadingRegion } from "@thinkrail/ui/skeleton";
import { cn } from "@thinkrail/ui/utils";
import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from "react";
import { useWebExtensionLoads, webExtensions, webOnlyExtensions } from "@/extensions";
import {
	focusSettingRow,
	SETTINGS_ROW_FOCUS,
	SETTINGS_ROW_INSET,
	SettingsGroup,
	SettingsLine,
	SettingsList,
	SettingsNotice,
	SettingsPage,
	SettingsTabs,
	useSettingsJump,
	useSettingsRowStop,
} from "@/settingsKit";
import {
	selectActiveRepoWorkspaceId,
	selectBuiltinExtensions,
	selectContextProject,
	selectInstalledExtensions,
	selectSupportsExtensionBrowse,
	selectSupportsInstalledExtensions,
	toast,
	useAppStore,
} from "@/store";
import {
	getTransport,
	refreshExtensionCatalog,
	supportsExtensionSettings,
	supportsPiPackages,
} from "@/transport";
import { ConfirmDialog } from "./ConfirmDialog";
import { ExtensionBrowse, ExtensionSearchField } from "./ExtensionBrowse";
import { ExtensionDetails } from "./ExtensionDetails";
import { ExtensionListRow } from "./ExtensionListRow";
import { ExtensionsAdvanced } from "./ExtensionsAdvanced";
import {
	type ExtensionFix,
	type ExtensionItem,
	type ExtensionsTab,
	type ExtensionsView,
	extensionItems,
	installedExtensionKey,
	jumpClearsFilter,
	jumpView,
	piPackageKey,
	splitExtensions,
	type WebHalfInfo,
} from "./extensionsModel";
import { InstallPackageDialog, type InstallPreset } from "./InstallPackageDialog";
import { SETTING } from "./settingsCatalog";
import { useExtensionBrowse } from "./useExtensionBrowse";
import { useInstalledExtensions } from "./useInstalledExtensions";
import { UPDATE_CHECK_KEY, usePiPackages } from "./usePiPackages";

const WEB_HALVES: ReadonlyMap<string, WebHalfInfo> = new Map(
	webExtensions.map((extension) => [
		extension.name,
		{ title: extension.title, cards: extension.toolRenderers !== undefined },
	]),
);

const LIST = "extensions";
const ADVANCED_LINK = "extensions-advanced-link";

function viewKey(view: ExtensionsView): string {
	if ("detail" in view) return `detail:${view.detail}`;
	return "advanced" in view ? "advanced" : `tab:${view.tab}`;
}

function listRowId(item: ExtensionItem): string {
	return `${LIST}/${item.key}`;
}

function AdvancedLink({ count, onOpen }: { count: number | null; onOpen: () => void }) {
	const t = useT();
	const stop = useSettingsRowStop(ADVANCED_LINK);
	return (
		<button
			type="button"
			{...stop}
			data-testid={ADVANCED_LINK}
			className={cn(
				"flex items-center justify-between gap-8 rounded-sm py-8 text-left transition-colors hover:bg-control-bg-hovered",
				SETTINGS_ROW_INSET,
				SETTINGS_ROW_FOCUS,
			)}
			onClick={onOpen}
		>
			<span className="flex min-w-0 flex-col gap-2">
				<span className="tr-text-ui text-text-default">
					{t("settings.extensions.advanced.link")}
				</span>
				<span className="tr-text-metadata text-text-muted">
					{count === null
						? t("settings.extensions.advanced.linkHint")
						: t("settings.extensions.advanced.linkCount", { count })}
				</span>
			</span>
			<RiArrowRightSLine aria-hidden className="size-16 shrink-0 text-text-muted" />
		</button>
	);
}

export function ExtensionsSettings() {
	const t = useT();
	const disabled = useAppStore((state) => state.disabledExtensions);
	const extensionSettings = useAppStore((state) => state.extensionSettings);
	const disabledPackages = useAppStore((state) => state.disabledPackages);
	const packagesVersion = useAppStore((state) => state.packagesVersion);
	const protocolVersion = useAppStore((state) => state.protocolVersion);
	const workspaceId = useAppStore(selectActiveRepoWorkspaceId);
	const projectName = useAppStore((state) =>
		selectActiveRepoWorkspaceId(state) ? selectContextProject(state)?.name : undefined,
	);
	const packagesSupported = supportsPiPackages(protocolVersion);
	const settingsSupported = supportsExtensionSettings(protocolVersion);
	const catalogRead = useAppStore((state) => state.extensionCatalog);
	const welcomeGeneration = useAppStore((state) => state.welcomeGeneration);
	const builtinRead = selectBuiltinExtensions(catalogRead);
	const installed = selectInstalledExtensions(catalogRead);
	const installedSupported = selectSupportsInstalledExtensions({ protocolVersion });
	const webLoads = useWebExtensionLoads();
	const browseSupported = packagesSupported && selectSupportsExtensionBrowse({ protocolVersion });
	const [view, setView] = useState<ExtensionsView>({ tab: "installed" });
	const [query, setQuery] = useState("");
	const [packagesAttempt, setPackagesAttempt] = useState(0);
	const [catalogRetrying, setCatalogRetrying] = useState(false);
	const [installOpen, setInstallOpen] = useState(false);
	const [installPreset, setInstallPreset] = useState<InstallPreset | null>(null);
	const [installKey, setInstallKey] = useState(0);
	const [browseQuery, setBrowseQuery] = useState("");
	const browse = useExtensionBrowse({ enabled: browseSupported, installedCatalog: catalogRead });
	const openInstall = (preset: InstallPreset | null) => {
		setInstallPreset(preset);
		setInstallKey((key) => key + 1);
		setInstallOpen(true);
	};
	const packages = usePiPackages({
		enabled: packagesSupported,
		workspaceId,
		packagesVersion: packagesVersion + packagesAttempt,
		disabledPackages,
	});
	const extensions = useInstalledExtensions({
		enabled: installedSupported,
		disabledExtensions: disabled,
	});

	useEffect(() => {
		if (welcomeGeneration > 0) void refreshExtensionCatalog();
	}, [welcomeGeneration]);

	const { catalog, removeTarget } = packages;
	const loaded = catalog !== "loading" && catalog !== "failed" ? catalog : null;
	const builtins = Array.isArray(builtinRead) ? builtinRead : [];
	const webFailures = new Map(
		[...webLoads.values()].flatMap((load) =>
			load.status === "failed" ? [[load.name, load.message] as const] : [],
		),
	);
	const items = extensionItems(t, {
		builtins,
		webOnly: Array.isArray(builtinRead)
			? webOnlyExtensions(new Set(builtins.map((entry) => entry.name)))
			: [],
		web: WEB_HALVES,
		installed,
		packages: loaded?.packages ?? [],
		disabledExtensions: disabled,
		extensionUpdates: extensions.updates,
		packageUpdates: packages.updates,
		webFailures,
	});

	const jump = useSettingsJump();
	const jumpTarget = jump ? jumpView(jump.id, items) : null;
	const jumpKey = jump && jumpTarget ? `${jump.seq}:${viewKey(jumpTarget)}` : null;
	const applyJump = useEffectEvent(() => {
		if (!jumpTarget || !jump) return;
		setView(jumpTarget);
		if (jumpClearsFilter(jump.id)) setQuery("");
	});
	useEffect(() => {
		if (jumpKey !== null) applyJump();
	}, [jumpKey]);

	const toggleBuiltin = (name: string, enabled: boolean) => {
		const next = enabled
			? disabled.filter((candidate) => candidate !== name)
			: [...disabled.filter((candidate) => candidate !== name), name];
		getTransport()
			.request("settings.update", { config: { disabledExtensions: next } })
			.catch(() => toast.error(t("settings.extensions.changeFailed")));
	};

	const changeBuiltinSetting = (name: string, key: string, value: boolean) => {
		getTransport()
			.request("settings.update", { config: { extensionSettings: { [name]: { [key]: value } } } })
			.catch(() => toast.error(t("settings.extensions.changeFailed")));
	};

	const toggle = (item: ExtensionItem, enabled: boolean) => {
		if (item.badge === "builtin") toggleBuiltin(item.name, enabled);
		else if (item.badge === "community")
			extensions.onAction({ kind: "toggle", entry: item.entry, enabled });
		else {
			const target = item.summary;
			packages.onAction({ kind: "togglePackage", rowKey: piPackageKey(target), target, enabled });
		}
	};

	const changeSetting = (item: ExtensionItem, key: string, value: boolean) => {
		if (item.badge === "builtin") changeBuiltinSetting(item.name, key, value);
		else if (item.badge === "community") {
			extensions.onAction({ kind: "setting", entry: item.entry, key, value });
		}
	};

	const act = (item: ExtensionItem, action: ExtensionFix) => {
		if (item.badge === "community") {
			if (action === "update") extensions.onAction({ kind: "update", entry: item.entry });
			if (action === "remove") extensions.onAction({ kind: "remove", entry: item.entry });
			return;
		}
		if (item.badge !== "package") return;
		const target = item.summary;
		const rowKey = piPackageKey(target);
		if (action === "update") packages.onAction({ kind: "update", rowKey, target });
		if (action === "remove") packages.onAction({ kind: "remove", rowKey, target });
		if (action === "reveal" && target.installedPath) {
			packages.onAction({ kind: "reveal", rowKey, path: target.installedPath });
		}
	};

	const rowState = (item: ExtensionItem) => {
		if (item.badge === "community") {
			const key = installedExtensionKey(item.entry);
			return { busy: extensions.busy.has(key), error: extensions.errors.get(key) };
		}
		if (item.badge === "package") {
			const key = piPackageKey(item.summary);
			return { busy: packages.busy.has(key), error: packages.errors.get(key) };
		}
		return { busy: false, error: undefined };
	};

	const toInstalled = () => setView({ tab: "installed" });
	const detailItem = "detail" in view ? items.find((item) => item.key === view.detail) : undefined;
	const detailGone = "detail" in view && detailItem === undefined;
	const anchor = useRef<HTMLDivElement>(null);
	const leaveGoneDetail = useEffectEvent(() => {
		setView({ tab: "installed" });
		const root = anchor.current?.closest<HTMLElement>("[data-settings-content]");
		requestAnimationFrame(() => {
			const active = document.activeElement;
			if (root && (active === null || active === document.body)) focusSettingRow(root, null);
		});
	});
	useEffect(() => {
		if (detailGone) leaveGoneDetail();
	}, [detailGone]);

	const packagesFailed = (
		<SettingsNotice
			variant="error"
			rowId="packages-failed"
			testId="packages-failed"
			action={
				<Button
					variant="outline"
					size="s"
					tabIndex={0}
					data-testid="packages-retry"
					onClick={() => setPackagesAttempt((value) => value + 1)}
				>
					{t("common.retry")}
				</Button>
			}
		>
			{t("settings.packages.loadFailed")}
		</SettingsNotice>
	);

	const list = (group: "attention" | "all", rows: readonly ExtensionItem[]) => (
		<SettingsList
			focusList={LIST}
			label={t(
				group === "attention"
					? "settings.extensions.group.attention"
					: "settings.extensions.group.all",
			)}
			rowIds={rows.map((item) => item.key)}
			testId={group === "attention" ? "extensions-attention-list" : "extensions-list"}
			onRemove={(id) => {
				const item = rows.find((candidate) => candidate.key === id);
				if (item?.actions.remove && !rowState(item).busy) act(item, "remove");
			}}
		>
			{rows.map((item) => {
				const state = rowState(item);
				return (
					<ExtensionListRow
						key={item.key}
						item={item}
						busy={state.busy}
						error={state.error}
						onOpen={() => setView({ detail: item.key })}
						onToggle={(enabled) => toggle(item, enabled)}
						onFix={(fix) => act(item, fix)}
					/>
				);
			})}
		</SettingsList>
	);

	const updateCount =
		(loaded?.packages ?? []).filter((summary) => packages.updates.has(piPackageKey(summary)))
			.length +
		installed.filter((entry) => extensions.updates.has(installedExtensionKey(entry))).length;
	const checking = packages.checkingUpdates || extensions.checkingUpdates;
	const checkError = packages.errors.get(UPDATE_CHECK_KEY) ?? extensions.checkError;
	const split = splitExtensions(items, query);

	const installedTab: ReactNode[] = [
		<div key="list" className="flex flex-col gap-24">
			<div className="flex flex-col gap-8">
				{loaded?.projectSettingsPath && !loaded.projectTrusted ? (
					<SettingsNotice variant="info" testId="packages-project-untrusted">
						{t("settings.packages.projectUntrusted")}
					</SettingsNotice>
				) : null}
				<SettingsLine rowId="extensions-toolbar" className="flex flex-wrap items-center gap-8 py-8">
					<ExtensionSearchField
						testId="extensions-search"
						className="min-w-160"
						label={t("settings.extensions.searchLabel")}
						placeholder={t("settings.extensions.searchLabel")}
						value={query}
						onChange={setQuery}
					/>
					{packagesSupported ? (
						<Button
							variant="outline"
							size="m"
							tabIndex={0}
							data-testid="packages-check-updates"
							disabled={checking}
							onClick={() => {
								packages.checkUpdates();
								if (installedSupported) extensions.checkUpdates();
							}}
						>
							{t(checking ? "settings.packages.checkingUpdates" : "settings.packages.checkUpdates")}
						</Button>
					) : null}
					{updateCount > 0 ? (
						<Button
							variant="primary"
							size="m"
							tabIndex={0}
							data-testid="packages-update-all"
							onClick={() => {
								packages.updateAll();
								extensions.updateFlagged(installed);
							}}
						>
							{t("settings.packages.updateAll")}
						</Button>
					) : null}
				</SettingsLine>
				{checkError ? (
					<span
						data-testid="packages-check-error"
						className="px-8 tr-text-metadata text-feedback-error"
					>
						{checkError}
					</span>
				) : null}
			</div>
			<div data-setting-id={SETTING.installedPackages.id} className="flex flex-col">
				<div data-setting-id={SETTING.bundledExtensions.id} className="flex flex-col gap-24">
					{split.attention.length > 0 ? (
						<SettingsGroup
							testId="extensions-attention"
							title={t("settings.extensions.group.attention")}
						>
							{list("attention", split.attention)}
						</SettingsGroup>
					) : null}
					<SettingsGroup testId="extensions-all" title={t("settings.extensions.group.all")}>
						{split.all.length > 0 ? list("all", split.all) : null}
						{query.trim() !== "" && split.all.length === 0 && split.attention.length === 0 ? (
							<p
								data-testid="extensions-no-match"
								className="px-8 py-8 tr-text-metadata text-text-muted"
							>
								{t("settings.extensions.noMatch", { query: query.trim() })}
							</p>
						) : null}
						{builtinRead === "loading" || (packagesSupported && catalog === "loading") ? (
							<LoadingRegion rows={2} className="py-8" />
						) : null}
						{builtinRead === "failed" ? (
							<SettingsNotice
								variant="error"
								rowId="extensions-failed"
								testId="extensions-failed"
								className="mt-8"
								action={
									<Button
										variant="outline"
										size="s"
										tabIndex={0}
										data-testid="extensions-retry"
										loading={catalogRetrying}
										onClick={() => {
											setCatalogRetrying(true);
											void refreshExtensionCatalog().finally(() => setCatalogRetrying(false));
										}}
									>
										{t("common.retry")}
									</Button>
								}
							>
								{t("settings.extensions.loadFailed")}
							</SettingsNotice>
						) : null}
						{packagesSupported && catalog === "failed" ? (
							<div className="mt-8">{packagesFailed}</div>
						) : null}
					</SettingsGroup>
				</div>
			</div>
		</div>,
		...(packagesSupported
			? [
					<AdvancedLink
						key="advanced"
						count={loaded ? loaded.loose.length : null}
						onOpen={() => setView({ advanced: true })}
					/>,
				]
			: []),
	];

	const tab: ExtensionsTab = "tab" in view ? view.tab : "installed";
	let body: ReactNode;
	if (detailItem) {
		const state = rowState(detailItem);
		body = (
			<ExtensionDetails
				item={detailItem}
				back={{
					label: t("settings.nav.extensions"),
					onBack: toInstalled,
					returnTo: listRowId(detailItem),
				}}
				settings={extensionSettings}
				settingsSupported={settingsSupported}
				busy={state.busy}
				error={state.error}
				onToggle={(enabled) => toggle(detailItem, enabled)}
				onSetting={(key, value) => changeSetting(detailItem, key, value)}
				onAction={(action) => act(detailItem, action)}
			/>
		);
	} else if ("advanced" in view && packagesSupported) {
		body = (
			<ExtensionsAdvanced
				catalog={catalog}
				back={{ label: t("settings.nav.extensions"), onBack: toInstalled, returnTo: ADVANCED_LINK }}
				busy={packages.busy}
				errors={packages.errors}
				onAction={packages.onAction}
				failed={packagesFailed}
			/>
		);
	} else {
		body = (
			<SettingsPage
				testId="settings-extensions"
				title={t("settings.nav.extensions")}
				description={t(
					packagesSupported
						? "settings.extensions.pageDescription"
						: "settings.extensions.descriptionBundledOnly",
				)}
				action={
					packagesSupported
						? {
								rowId: "extensions-add",
								control: (
									<Button
										variant="primary"
										size="m"
										tabIndex={0}
										data-testid="extensions-add"
										data-setting-id={browseSupported ? undefined : SETTING.installPackage.id}
										onClick={() =>
											browseSupported ? setView({ tab: "discover" }) : openInstall(null)
										}
									>
										{t("settings.extensions.addExtension")}
									</Button>
								),
							}
						: undefined
				}
			>
				{browseSupported ? (
					<SettingsTabs
						rowId="extensions-tabs"
						label={t("settings.nav.extensions")}
						testId="extensions-tabs"
						tabs={[
							{
								id: "installed",
								label: t("settings.extensions.tab.installed"),
								count: items.length,
								testId: "extensions-tab-installed",
							},
							{
								id: "discover",
								label: t("settings.extensions.tab.discover"),
								testId: "extensions-tab-discover",
							},
						]}
						value={tab}
						onSelect={(next: ExtensionsTab) => setView({ tab: next })}
					>
						{tab === "installed" ? (
							installedTab
						) : (
							<ExtensionBrowse
								read={browse.read}
								query={browseQuery}
								onQueryChange={setBrowseQuery}
								onRetry={browse.retry}
								onInstallFromLink={() => openInstall(null)}
								onInstall={(entry) =>
									openInstall({
										source: entry.install,
										title: entry.title ?? entry.name,
										version: entry.version,
										author: entry.author,
										description: entry.description,
										halves: entry.halves,
									})
								}
							/>
						)}
					</SettingsTabs>
				) : (
					installedTab
				)}
			</SettingsPage>
		);
	}

	return (
		<>
			<div ref={anchor} className="contents">
				{body}
			</div>
			{packagesSupported ? (
				<>
					<ConfirmDialog
						open={removeTarget !== null}
						onOpenChange={(open) => {
							if (!open) packages.cancelRemove();
						}}
						title={t("settings.packages.removeTitle", { name: removeTarget?.name ?? "" })}
						description={t("settings.packages.removeDescription", {
							path:
								removeTarget?.scope === "project"
									? (loaded?.projectSettingsPath ?? loaded?.settingsPath ?? "")
									: (loaded?.settingsPath ?? ""),
						})}
						confirmLabel={t("settings.packages.removeConfirm")}
						destructive
						confirmTestId="package-remove-confirm"
						onConfirm={packages.removeNow}
					/>
					<ConfirmDialog
						open={extensions.removeTarget !== null}
						onOpenChange={(open) => {
							if (!open) extensions.cancelRemove();
						}}
						title={t("settings.packages.removeTitle", {
							name: extensions.removeTarget?.title ?? "",
						})}
						description={t("settings.installedExtensions.removeDescription")}
						confirmLabel={t("settings.installedExtensions.removeConfirm")}
						destructive
						confirmTestId="installed-extension-remove-confirm"
						onConfirm={extensions.removeNow}
					/>
					<InstallPackageDialog
						key={installKey}
						preset={installPreset}
						open={installOpen}
						onOpenChange={setInstallOpen}
						catalog={loaded}
						workspaceId={workspaceId ?? null}
						projectName={projectName}
						install={packages.install}
						showcaseLink={installedSupported && !browseSupported}
					/>
				</>
			) : null}
		</>
	);
}
