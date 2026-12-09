import {
	type RemixiconComponentType,
	RiBookOpenLine,
	RiChatQuoteLine,
	RiLayoutMasonryLine,
	RiTerminalBoxLine,
	RiToolsLine,
	RiUserLine,
} from "@remixicon/react";
import type {
	ExtensionSettingValues,
	PiPackageResourceType,
	PiPackageSummary,
} from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
import { type Translator, useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import { Switch } from "@thinkrail/ui/switch";
import type { ReactNode } from "react";
import { EXTENSION_API_VERSION, extensionApiFit, webExtensionTitle } from "@/extensions";
import {
	type SettingsBack,
	SettingsGroup,
	SettingsLine,
	SettingsNotice,
	type SettingsNoticeVariant,
	SettingsPage,
	SettingsRow,
} from "@/settingsKit";
import { ExtensionTags, extensionToggleTestId } from "./ExtensionListRow";
import {
	addLabel,
	builtinSettingCopy,
	type ExtensionAdd,
	type ExtensionAttention,
	type ExtensionFix,
	type ExtensionItem,
	extensionSourceKind,
	itemSettings,
} from "./extensionsModel";
import { KIND_LABEL, resourceChips } from "./PiPackagesSettings";
import { installedExtensionSettingId } from "./settingsSearch";

export interface ExtensionDetailsProps {
	item: ExtensionItem;
	back: SettingsBack;
	settings: ExtensionSettingValues;
	settingsSupported: boolean;
	busy: boolean;
	error: string | undefined;
	onToggle: (enabled: boolean) => void;
	onSetting: (key: string, value: boolean) => void;
	onAction: (action: ExtensionFix) => void;
}

const ADD_ICON: Record<ExtensionAdd["kind"], RemixiconComponentType> = {
	tools: RiToolsLine,
	commands: RiTerminalBoxLine,
	skills: RiBookOpenLine,
	prompts: RiChatQuoteLine,
	cards: RiLayoutMasonryLine,
	forYou: RiUserLine,
};

const ADD_MEANING: Record<ExtensionAdd["kind"], MessageKey> = {
	tools: "settings.extensions.details.meaning.tools",
	commands: "settings.extensions.details.meaning.commands",
	skills: "settings.extensions.details.meaning.skills",
	prompts: "settings.extensions.details.meaning.prompts",
	cards: "settings.extensions.details.meaning.cards",
	forYou: "settings.extensions.details.meaning.forYou",
};

function addTitle(t: Translator, add: ExtensionAdd): string {
	return add.kind === "cards" ? t("settings.installedExtensions.chatCards") : addLabel(t, add);
}

function addNames(add: ExtensionAdd): readonly string[] {
	switch (add.kind) {
		case "tools":
			return add.ids;
		case "commands":
			return add.names.map((name) => `/${name}`);
		case "skills":
		case "prompts":
			return add.names;
		default:
			return [];
	}
}

function AddsGroup({ item }: { item: ExtensionItem }) {
	const t = useT();
	const waiting = item.badge === "package" && item.summary.installedPath !== undefined;
	if (item.adds.length === 0 && !waiting) return null;
	return (
		<SettingsGroup testId="extension-details-adds" title={t("settings.extensions.details.adds")}>
			{item.adds.length === 0 ? (
				<p className="px-8 tr-text-metadata text-text-muted">
					{t("settings.extensions.details.nothingYet")}
				</p>
			) : (
				item.adds.map((add) => {
					const Icon = ADD_ICON[add.kind];
					const names = addNames(add);
					return (
						<div
							key={add.kind}
							data-testid={`extension-adds-${add.kind}`}
							className="flex gap-12 border-border-muted border-b px-8 py-8"
						>
							<span
								aria-hidden
								className="flex size-24 shrink-0 items-center justify-center rounded-sm bg-control-bg text-text-muted"
							>
								<Icon className="size-14" />
							</span>
							<span className="flex min-w-0 flex-col gap-2">
								<span className="tr-text-ui text-text-default">{addTitle(t, add)}</span>
								<span className="tr-text-metadata text-text-muted">{t(ADD_MEANING[add.kind])}</span>
								{names.length > 0 ? (
									<span className="flex flex-wrap gap-x-8 gap-y-2">
										{names.map((name) => (
											<code
												key={name}
												data-testid={`extension-add-${name}`}
												className="wrap-anywhere tr-code-text-small text-text-muted"
											>
												{name}
											</code>
										))}
									</span>
								) : null}
							</span>
						</div>
					);
				})
			)}
		</SettingsGroup>
	);
}

const RESOURCE_LABEL: Record<PiPackageResourceType, MessageKey> = {
	extensions: "settings.packages.resources.extensions",
	skills: "settings.packages.resources.skills",
	prompts: "settings.packages.resources.prompts",
};

function ContentsGroup({ summary }: { summary: PiPackageSummary }) {
	const t = useT();
	const groups = (["extensions", "skills", "prompts"] as const)
		.map((type) => ({ type, items: summary.resources.filter((r) => r.type === type) }))
		.filter((group) => group.items.length > 0);
	if (groups.length === 0) return null;
	return (
		<SettingsGroup testId="package-resources" title={t("settings.extensions.details.contents")}>
			<div className="flex flex-col gap-8 px-8">
				{groups.map((group) => (
					<div key={group.type} className="flex flex-col gap-2">
						<span className="tr-text-label-pill text-text-subtle">
							{t(RESOURCE_LABEL[group.type])}
						</span>
						{group.items.map((resource) => (
							<div
								key={resource.path}
								data-testid={`package-resource-${resource.displayName}`}
								className="flex items-center justify-between gap-12 py-2"
							>
								<span className="flex min-w-0 flex-col">
									<span className="wrap-anywhere tr-code-text-small text-text-default">
										{resource.displayName}
									</span>
									<span className="wrap-anywhere tr-code-text-small text-text-subtle">
										{resource.path}
									</span>
									{resource.type === "extensions" && resource.enabled ? (
										<span className="wrap-anywhere tr-text-metadata text-text-muted">
											{resourceChips(resource).join(" · ")}
										</span>
									) : null}
								</span>
								{resource.enabled ? null : (
									<span className="shrink-0 tr-text-metadata text-text-muted">
										{t("settings.packages.resourceOff")}
									</span>
								)}
							</div>
						))}
					</div>
				))}
			</div>
		</SettingsGroup>
	);
}

function aboutRows(t: Translator, item: ExtensionItem): [string, ReactNode][] {
	const allProjects = t("settings.extensions.details.allProjects");
	switch (item.badge) {
		case "builtin":
			return [
				[t("settings.extensions.details.madeBy"), t("settings.extensions.details.thinkrail")],
				[t("settings.extensions.details.version"), t("settings.extensions.details.shipsWithApp")],
				[t("settings.extensions.details.appliesTo"), allProjects],
			];
		case "community": {
			const source = item.entry.source ?? item.entry.name;
			return [
				[t("settings.extensions.details.package"), item.entry.name],
				...(item.entry.version
					? [[t("settings.extensions.details.version"), item.entry.version] as [string, string]]
					: []),
				[
					t("settings.extensions.details.source"),
					`${t(KIND_LABEL[extensionSourceKind(source)])} · ${source}`,
				],
				[t("settings.extensions.details.appliesTo"), allProjects],
			];
		}
		case "package": {
			const { summary } = item;
			return [
				...(summary.version
					? [[t("settings.extensions.details.version"), summary.version] as [string, string]]
					: []),
				[
					t("settings.extensions.details.source"),
					`${t(KIND_LABEL[summary.kind])} · ${summary.source}`,
				],
				[
					t("settings.extensions.details.appliesTo"),
					summary.scope === "user" ? allProjects : t("settings.extensions.details.thisRepository"),
				],
				...(summary.installedPath
					? [[t("settings.extensions.details.folder"), summary.installedPath] as [string, string]]
					: []),
			];
		}
	}
}

function attentionNotice(
	t: Translator,
	item: ExtensionItem,
	attention: ExtensionAttention,
): { testId: string; variant: SettingsNoticeVariant; body: ReactNode } {
	switch (attention.kind) {
		case "failed":
			return item.badge === "package"
				? {
						testId: "package-load-error",
						variant: "error",
						body: t("settings.packages.failedToLoad", { error: attention.error }),
					}
				: {
						testId: "installed-extension-error",
						variant: "error",
						body: (
							<>
								<span>{attention.error}</span>
								<span className="text-text-muted">
									{t("settings.installedExtensions.failedHint")}
								</span>
							</>
						),
					};
		case "incompatible": {
			const older =
				extensionApiFit(item.badge === "package" ? undefined : item.entry.api) ===
				"builtForOlderApp";
			return {
				testId: "installed-extension-incompatible",
				variant: "warning",
				body: (
					<>
						<span>
							{t(
								older
									? "settings.installedExtensions.incompatible.older"
									: "settings.installedExtensions.incompatible.newer",
							)}
						</span>
						{attention.error ? <span className="text-text-muted">{attention.error}</span> : null}
						<span className="text-text-muted">
							{older
								? t("settings.installedExtensions.incompatible.olderHint", {
										version: EXTENSION_API_VERSION,
									})
								: t("settings.installedExtensions.incompatible.newerHint")}
						</span>
					</>
				),
			};
		}
		case "notInstalled":
			return {
				testId: "package-not-installed",
				variant: "warning",
				body: t("settings.extensions.attention.notInstalledHint"),
			};
		case "webFailed":
			return {
				testId: "installed-extension-web-failed",
				variant: "warning",
				body: t("settings.installedExtensions.webFailed", { error: attention.message }),
			};
		case "update":
			return {
				testId: "extension-update-available",
				variant: "info",
				body: t("settings.extensions.attention.updateHint"),
			};
	}
}

const FIX_LABEL: Record<ExtensionFix, MessageKey> = {
	update: "settings.packages.update",
	reveal: "settings.packages.openFolder",
	remove: "settings.packages.remove",
};

function supersedingTitle(t: Translator, by: NonNullable<PiPackageSummary["supersededBy"]>) {
	const key = webExtensionTitle(by.name);
	return key ? t(key) : by.title;
}

function SwitchNote({ item }: { item: ExtensionItem }) {
	const t = useT();
	if (item.badge !== "package") return null;
	const { summary } = item;
	return (
		<>
			{summary.shadowed ? (
				<span data-testid="package-shadowed" className="block">
					{t("settings.packages.shadowed")}
				</span>
			) : null}
			{summary.supersededBy ? (
				<span data-testid="package-superseded" className="block">
					{t("settings.packages.supersededBy", {
						extension: supersedingTitle(t, summary.supersededBy),
					})}
				</span>
			) : null}
		</>
	);
}

export function ExtensionDetails({
	item,
	back,
	settings,
	settingsSupported,
	busy,
	error,
	onToggle,
	onSetting,
	onAction,
}: ExtensionDetailsProps) {
	const t = useT();
	const notice = item.attention ? attentionNotice(t, item, item.attention) : null;
	const fix = item.attention?.fix;
	const declared = settingsSupported ? itemSettings(item) : [];
	const values = settings[item.name] ?? {};
	const actions: ExtensionFix[] = [
		...(item.actions.update ? (["update"] as const) : []),
		...(item.actions.reveal ? (["reveal"] as const) : []),
		...(item.actions.remove ? (["remove"] as const) : []),
	];
	return (
		<SettingsPage
			testId="extension-details"
			title={item.title}
			back={back}
			description={
				<span className="flex flex-wrap items-center gap-8" data-testid="extension-details-tags">
					<ExtensionTags item={item} />
				</span>
			}
		>
			<div
				className="flex flex-col gap-8"
				data-setting-id={
					item.badge === "community" ? installedExtensionSettingId(item.name) : undefined
				}
			>
				{notice ? (
					<SettingsNotice
						variant={notice.variant}
						rowId="extension-details-attention"
						testId={notice.testId}
						action={
							fix ? (
								<Button
									variant="outline"
									size="s"
									tabIndex={0}
									data-testid="extension-fix"
									data-fix={fix}
									disabled={busy}
									onClick={() => onAction(fix)}
								>
									{t(FIX_LABEL[fix])}
								</Button>
							) : undefined
						}
					>
						<span className="flex flex-col gap-2 break-words">{notice.body}</span>
					</SettingsNotice>
				) : null}
				{item.switchable ? (
					<SettingsRow
						rowId="extension-details-switch"
						label={t("settings.extensions.details.enabled")}
						description={
							item.badge === "package" ? (
								<>
									<span className="block">{t("settings.extensions.details.packageSwitch")}</span>
									<SwitchNote item={item} />
								</>
							) : undefined
						}
						control={
							<Switch
								checked={item.enabled}
								label={t("settings.extensions.enable", { title: item.title })}
								testId={extensionToggleTestId(item)}
								tabIndex={0}
								disabled={item.badge === "package" && busy}
								onCheckedChange={onToggle}
							/>
						}
						reset={
							item.badge === "builtin"
								? { changed: !item.enabled, onReset: () => onToggle(true) }
								: undefined
						}
					/>
				) : null}
			</div>
			{item.description ? (
				<SettingsGroup title={t("settings.extensions.details.does")}>
					<p
						data-testid="extension-details-description"
						className="px-8 tr-text-ui text-text-default"
					>
						{item.description}
					</p>
				</SettingsGroup>
			) : null}
			<AddsGroup item={item} />
			{declared.length > 0 ? (
				<SettingsGroup
					testId="extension-details-settings"
					title={t("settings.extensions.details.settings")}
				>
					{declared.map((setting) => {
						const copy =
							item.badge === "builtin" ? builtinSettingCopy(item.name, setting.key) : undefined;
						const label = copy ? t(copy.title) : (setting.title ?? setting.key);
						const description = copy ? t(copy.description) : setting.description;
						const value = values[setting.key] ?? setting.default;
						const id = `extension-setting-${item.name}-${setting.key}`;
						return (
							<SettingsRow
								key={setting.key}
								settingId={
									copy ? copy.settingId : installedExtensionSettingId(item.name, setting.key)
								}
								rowId={id}
								testId={id}
								label={label}
								description={description}
								control={
									<Switch
										checked={value}
										disabled={!item.enabled}
										label={label}
										testId={`extension-setting-toggle-${item.name}-${setting.key}`}
										tabIndex={0}
										onCheckedChange={(next) => onSetting(setting.key, next)}
									/>
								}
								reset={{
									changed: value !== setting.default,
									disabled: !item.enabled,
									onReset: () => onSetting(setting.key, setting.default),
								}}
							/>
						);
					})}
				</SettingsGroup>
			) : null}
			{item.badge === "package" ? <ContentsGroup summary={item.summary} /> : null}
			<SettingsGroup
				testId="extension-details-about"
				title={t("settings.extensions.details.about")}
			>
				<dl className="grid grid-cols-[max-content_1fr] gap-x-16 gap-y-4 px-8 pb-8 tr-text-metadata">
					{aboutRows(t, item).map(([label, value]) => (
						<div key={label} className="contents">
							<dt className="text-text-muted">{label}</dt>
							<dd className="wrap-anywhere text-text-default">{value}</dd>
						</div>
					))}
				</dl>
				{actions.length > 0 ? (
					<SettingsLine
						rowId="extension-details-actions"
						testId="extension-details-actions"
						className="flex flex-wrap gap-8 py-8"
					>
						{actions.map((action) => (
							<Button
								key={action}
								variant="outline"
								size="s"
								{...(action === "remove" ? { tone: "danger" as const } : {})}
								tabIndex={0}
								data-testid={`extension-action-${action}`}
								disabled={busy}
								onClick={() => onAction(action)}
							>
								{t(FIX_LABEL[action])}
							</Button>
						))}
					</SettingsLine>
				) : (
					<p
						data-testid="extension-details-builtin"
						className="px-8 tr-text-metadata text-text-muted"
					>
						{t("settings.extensions.details.cantRemove")}
					</p>
				)}
				{error ? (
					<SettingsNotice variant="error" testId="extension-action-error" className="mt-8">
						<span className="break-words">{error}</span>
					</SettingsNotice>
				) : null}
			</SettingsGroup>
		</SettingsPage>
	);
}
