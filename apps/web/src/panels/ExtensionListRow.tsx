import {
	type RemixiconComponentType,
	RiArrowRightCircleLine,
	RiArrowRightSLine,
	RiBarChartBoxLine,
	RiBox3Line,
	RiFileList3Line,
	RiFlowChart,
	RiGlobalLine,
	RiKeyboardLine,
	RiPuzzle2Line,
	RiPuzzleLine,
	RiQuestionAnswerLine,
} from "@remixicon/react";
import type { MessageKey } from "@thinkrail/locales";
import { type Translator, useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import { Switch } from "@thinkrail/ui/switch";
import { cn } from "@thinkrail/ui/utils";
import { extensionApiFit, webExtensionTitle } from "@/extensions";
import {
	SETTINGS_LIST_PRIMARY,
	SETTINGS_ROW_FOCUS,
	SETTINGS_ROW_INSET,
	SETTINGS_TAG,
	SettingsNotice,
	useSettingsListRow,
} from "@/settingsKit";
import {
	addsLine,
	type ExtensionAttention,
	type ExtensionBadge,
	type ExtensionFix,
	type ExtensionItem,
} from "./extensionsModel";

const BUILTIN_ICONS: Readonly<Record<string, RemixiconComponentType>> = {
	"ask-user-question": RiQuestionAnswerLine,
	"hint-mode": RiKeyboardLine,
	"next-steps": RiArrowRightCircleLine,
	outputs: RiFileList3Line,
	"session-insights": RiBarChartBoxLine,
	visualize: RiFlowChart,
	"web-access": RiGlobalLine,
};

const KIND_ICONS: Readonly<Record<ExtensionBadge, RemixiconComponentType>> = {
	builtin: RiPuzzle2Line,
	community: RiPuzzleLine,
	package: RiBox3Line,
};

function ExtensionIcon({ item }: { item: ExtensionItem }) {
	const Icon =
		(item.badge === "builtin" ? BUILTIN_ICONS[item.name] : undefined) ?? KIND_ICONS[item.badge];
	return (
		<span
			aria-hidden
			className="flex size-32 shrink-0 items-center justify-center rounded-sm bg-control-bg text-text-muted"
		>
			<Icon className="size-16" />
		</span>
	);
}

const BADGE_LABEL: Record<ExtensionBadge, MessageKey> = {
	builtin: "settings.extensions.badge.builtin",
	community: "settings.extensions.badge.community",
	package: "settings.packages.type",
};

const ERROR_TAG = cn(SETTINGS_TAG, "border-feedback-error text-feedback-error");
const WARNING_TAG = cn(SETTINGS_TAG, "border-feedback-warning text-feedback-warning");

function attentionTag(t: Translator, attention: ExtensionAttention) {
	switch (attention.kind) {
		case "failed":
			return { label: t("settings.installedExtensions.failedTag"), className: ERROR_TAG };
		case "incompatible":
			return {
				label: t("settings.installedExtensions.incompatibleTag"),
				className: WARNING_TAG,
			};
		case "notInstalled":
			return { label: t("settings.packages.notInstalled"), className: WARNING_TAG };
		case "webFailed":
			return { label: t("settings.extensions.attention.webFailed"), className: WARNING_TAG };
		case "update":
			return { label: t("settings.packages.updateAvailable"), className: WARNING_TAG };
	}
}

export function ExtensionTags({ item }: { item: ExtensionItem }) {
	const t = useT();
	const tag = item.attention ? attentionTag(t, item.attention) : null;
	return (
		<>
			<span data-testid="extension-badge" className={cn(SETTINGS_TAG, "text-text-muted")}>
				{t(BADGE_LABEL[item.badge])}
			</span>
			{tag ? (
				<span data-testid="extension-attention" className={tag.className}>
					{tag.label}
				</span>
			) : null}
		</>
	);
}

/** The one line under a title that says what is wrong, for a row in Needs attention. */
export function attentionSummary(t: Translator, item: ExtensionItem): string | null {
	const attention = item.attention;
	if (!attention) return null;
	switch (attention.kind) {
		case "failed":
			return t("settings.packages.failedToLoad", { error: attention.error });
		case "incompatible":
			return extensionApiFit(item.badge === "package" ? undefined : item.entry.api) ===
				"builtForOlderApp"
				? t("settings.installedExtensions.incompatible.older")
				: t("settings.installedExtensions.incompatible.newer");
		case "notInstalled":
			return t("settings.extensions.attention.notInstalled");
		case "webFailed":
			return t("settings.extensions.attention.webFailedShort");
		case "update":
			return null;
	}
}

/** "Replaced by … while it is on." for a package a ThinkRail extension that is on replaces: its tools and commands stay out of chats. */
export function supersededNote(t: Translator, item: ExtensionItem): string | null {
	const by = item.badge === "package" ? item.summary.supersededBy : undefined;
	if (!by) return null;
	const key = webExtensionTitle(by.name);
	return t("settings.packages.supersededBy", { extension: key ? t(key) : by.title });
}

export const FIX_LABEL: Record<ExtensionFix, MessageKey> = {
	update: "settings.packages.update",
	reveal: "settings.packages.openFolder",
	remove: "settings.packages.remove",
};

export interface ExtensionListRowProps {
	item: ExtensionItem;
	busy: boolean;
	error: string | undefined;
	onOpen: () => void;
	onToggle: (enabled: boolean) => void;
	onFix: (fix: ExtensionFix) => void;
}

export function extensionToggleTestId(item: ExtensionItem): string {
	return item.badge === "package" ? "package-toggle" : `extension-toggle-${item.name}`;
}

export function ExtensionListRow({
	item,
	busy,
	error,
	onOpen,
	onToggle,
	onFix,
}: ExtensionListRowProps) {
	const t = useT();
	const { rowProps, primaryProps, sideProps } = useSettingsListRow(item.key);
	const off = item.switchable && !item.enabled;
	const summary = attentionSummary(t, item);
	const adds = addsLine(t, item.adds);
	const superseded = supersededNote(t, item);
	const shadowed = item.badge === "package" && item.summary.shadowed === true;
	const fix = item.attention?.fix;
	return (
		<li
			{...rowProps}
			data-testid="extension-list-row"
			data-key={item.key}
			data-kind={item.badge}
			data-name={item.name}
			data-enabled={item.enabled ? "true" : "false"}
			data-attention={item.attention?.kind}
			data-state={item.badge === "community" ? (item.entry.state ?? "loaded") : undefined}
			className={cn(
				"flex flex-col gap-4 border-border-muted border-b py-6 last:border-b-0",
				SETTINGS_ROW_INSET,
				SETTINGS_ROW_FOCUS,
			)}
		>
			<div className="flex items-center gap-8">
				<button
					type="button"
					{...primaryProps}
					data-testid="extension-list-open"
					aria-label={t("settings.extensions.open", { title: item.title })}
					className={cn(SETTINGS_LIST_PRIMARY, "flex-row items-center gap-12")}
					onClick={onOpen}
				>
					<ExtensionIcon item={item} />
					<span className="flex min-w-0 flex-1 flex-col gap-2">
						<span className="flex min-w-0 flex-wrap items-center gap-x-8 gap-y-4">
							<span
								className={cn(
									"wrap-anywhere tr-title-compact",
									off ? "text-text-muted" : "text-text-default",
								)}
							>
								{item.title}
							</span>
							<ExtensionTags item={item} />
						</span>
						{summary ? (
							<span
								data-testid="extension-attention-summary"
								className="line-clamp-2 wrap-anywhere tr-text-metadata text-text-muted"
							>
								{summary}
							</span>
						) : item.description ? (
							<span
								className={cn(
									"truncate tr-text-metadata",
									off ? "text-text-subtle" : "text-text-muted",
								)}
							>
								{item.description}
							</span>
						) : null}
						{adds ? (
							<span
								data-testid="extension-adds"
								className={cn("tr-text-metadata", off ? "text-text-subtle" : "text-text-muted")}
							>
								{adds}
							</span>
						) : null}
						{shadowed ? (
							<span data-testid="extension-shadowed" className="tr-text-metadata text-text-muted">
								{t("settings.packages.shadowed")}
							</span>
						) : null}
						{superseded ? (
							<span data-testid="extension-superseded" className="tr-text-metadata text-text-muted">
								{superseded}
							</span>
						) : null}
					</span>
				</button>
				<div className="flex shrink-0 items-center gap-8">
					{fix ? (
						<Button
							variant="outline"
							size="s"
							{...sideProps}
							data-testid="extension-fix"
							data-fix={fix}
							disabled={busy}
							onClick={() => onFix(fix)}
						>
							{t(FIX_LABEL[fix])}
						</Button>
					) : null}
					{item.switchable ? (
						<Switch
							checked={item.enabled}
							label={t("settings.extensions.enable", { title: item.title })}
							testId={extensionToggleTestId(item)}
							{...sideProps}
							disabled={item.badge === "package" && busy}
							onCheckedChange={onToggle}
						/>
					) : null}
					<RiArrowRightSLine aria-hidden className="size-16 text-text-muted" />
				</div>
			</div>
			{error ? (
				<SettingsNotice variant="error" testId="extension-action-error" className="mt-4">
					<span className="break-words">{error}</span>
				</SettingsNotice>
			) : null}
		</li>
	);
}
