import { RiCheckLine, RiPuzzleLine, RiSearchLine } from "@remixicon/react";
import type {
	ExtensionBrowseEntry,
	ExtensionBrowseResult,
	WsErrorCode,
} from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
import { type Translator, useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import { isImeComposing } from "@thinkrail/ui/keyboard";
import { LoadingRegion } from "@thinkrail/ui/skeleton";
import { cn } from "@thinkrail/ui/utils";
import { extensionApiFit } from "@/extensions";
import {
	SETTINGS_ROW_FOCUS,
	SETTINGS_ROW_INSET,
	SETTINGS_ROWS,
	SETTINGS_TAG,
	SettingsLine,
	SettingsList,
	SettingsNotice,
	useSettingsListRow,
} from "@/settingsKit";
import { SETTING } from "./settingsCatalog";

export const AUTHORING_GUIDE_URL = "https://thinkrail.ai/docs/build-an-extension/";
export const EXTENSIONS_SHOWCASE_URL = "https://thinkrail.ai/extensions/";
export const PI_GALLERY_URL = "https://pi.dev/packages";

export type ExtensionBrowseRead =
	| { status: "loading" }
	| { status: "failed"; code: WsErrorCode | undefined }
	| { status: "loaded"; result: ExtensionBrowseResult };

const FAILURE_COPY: Partial<Record<WsErrorCode, MessageKey>> = {
	EXTENSION_CATALOG_OFFLINE: "settings.extensionBrowse.failed.offline",
	EXTENSION_CATALOG_INVALID: "settings.extensionBrowse.failed.invalid",
};

const INPUT_CLASS =
	"h-32 w-full rounded-sm border border-control-border-default bg-control-bg pr-8 pl-24 tr-text-ui text-text-default transition-colors placeholder:text-text-muted focus:border-control-border-active focus-visible:focus-ring";

/** A search field row's input: Esc clears a query first and only then leaves for the row. */
export function ExtensionSearchField({
	testId,
	label,
	placeholder,
	value,
	onChange,
	className,
}: {
	testId: string;
	label: string;
	placeholder: string;
	value: string;
	onChange: (value: string) => void;
	className?: string;
}) {
	return (
		<div className={cn("relative flex min-w-0 flex-1 items-center", className)}>
			<RiSearchLine
				aria-hidden
				className="pointer-events-none absolute left-8 size-14 text-text-muted"
			/>
			<input
				data-testid={testId}
				type="text"
				tabIndex={0}
				aria-label={label}
				className={INPUT_CLASS}
				value={value}
				placeholder={placeholder}
				spellCheck={false}
				autoComplete="off"
				onChange={(event) => onChange(event.currentTarget.value)}
				onKeyDown={(event) => {
					if (event.key !== "Escape" || value === "") return;
					if (isImeComposing(event.nativeEvent)) return;
					event.preventDefault();
					onChange("");
				}}
			/>
		</div>
	);
}

export function matchesBrowseQuery(entry: ExtensionBrowseEntry, query: string): boolean {
	const needle = query.trim().toLowerCase();
	if (!needle) return true;
	return [entry.title, entry.name, entry.description, entry.author].some((field) =>
		field?.toLowerCase().includes(needle),
	);
}

/** "Adds agent features · chat cards" from a listing's halves: only what a half's presence guarantees. */
export function listingAddsLine(
	t: Translator,
	halves: readonly ExtensionBrowseEntry["halves"][number][],
): string | null {
	const listed = [
		...(halves.includes("server") ? [t("settings.extensionBrowse.adds.features")] : []),
		...(halves.includes("web") ? [t("settings.extensions.adds.cards")] : []),
	];
	return listed.length > 0 ? t("settings.extensions.adds", { list: listed.join(" · ") }) : null;
}

/** "by Jane Doe · v1.2.0", or the version alone when the listing names no author. */
export function listingByline(
	t: Translator,
	listing: { author?: string | undefined; version?: string | undefined },
): string | null {
	const version = listing.version
		? t("settings.extensionBrowse.version", { version: listing.version })
		: null;
	const author = listing.author
		? t("settings.extensionBrowse.byAuthor", { author: listing.author })
		: null;
	const parts = [author, version].filter((part): part is string => part !== null);
	return parts.length > 0 ? parts.join(" · ") : null;
}

type SideProps = ReturnType<typeof useSettingsListRow>["sideProps"];

const LINK_CLASS =
	"tr-text-metadata text-primary underline underline-offset-2 focus-visible:focus-ring";

function ExternalLink({
	href,
	label,
	testId,
	sideProps,
}: {
	href: string;
	label: string;
	testId: string;
	sideProps?: SideProps;
}) {
	return (
		<a
			tabIndex={0}
			{...sideProps}
			data-testid={testId}
			href={href}
			target="_blank"
			rel="noopener noreferrer"
			className={LINK_CLASS}
		>
			{label} ↗
		</a>
	);
}

export function ExtensionBrowseCard({
	entry,
	onInstall,
}: {
	entry: ExtensionBrowseEntry;
	onInstall: (entry: ExtensionBrowseEntry) => void;
}) {
	const t = useT();
	const { rowProps, sideProps } = useSettingsListRow(entry.name);
	const title = entry.title ?? entry.name;
	const fit = extensionApiFit(entry.api);
	const incompatible = !entry.installed && fit !== "compatible";
	const byline = listingByline(t, entry);
	const adds = listingAddsLine(t, entry.halves);
	return (
		<li
			{...rowProps}
			data-testid="extension-browse-card"
			data-name={entry.name}
			className={cn(
				"flex flex-wrap items-start gap-x-12 gap-y-8 border-border-muted border-b py-8 last:border-b-0",
				SETTINGS_ROW_INSET,
				SETTINGS_ROW_FOCUS,
			)}
		>
			<div className="flex min-w-0 flex-1 basis-[16rem] items-start gap-12">
				<span
					aria-hidden
					className="mt-2 flex size-32 shrink-0 items-center justify-center rounded-sm bg-control-bg text-text-muted"
				>
					<RiPuzzleLine className="size-16" />
				</span>
				<div className="flex min-w-0 flex-1 flex-col items-start gap-2 py-2">
					<span className="flex min-w-0 max-w-full flex-wrap items-baseline gap-x-8 gap-y-2">
						<span className="wrap-anywhere tr-title-compact text-text-default">{title}</span>
						{byline ? (
							<span
								data-testid="extension-browse-byline"
								className="wrap-anywhere tr-text-metadata text-text-muted"
							>
								{byline}
							</span>
						) : null}
					</span>
					{entry.description ? (
						<span className="tr-text-ui text-text-default break-words">{entry.description}</span>
					) : null}
					{incompatible ? (
						<span className="flex min-w-0 max-w-full flex-wrap items-center gap-x-8 gap-y-2">
							<span
								data-testid="extension-browse-incompatible"
								className={cn(
									SETTINGS_TAG,
									"min-w-0 shrink border-feedback-warning text-feedback-warning",
								)}
							>
								{fit === "builtForOlderApp"
									? t("settings.installedExtensions.incompatible.older")
									: t("settings.installedExtensions.incompatible.newer")}
							</span>
							<span
								data-testid="extension-browse-incompatible-hint"
								className="wrap-anywhere tr-text-metadata text-text-muted"
							>
								{t("settings.extensionBrowse.incompatibleHint", { api: entry.api })}
							</span>
						</span>
					) : adds ? (
						<span data-testid="extension-browse-adds" className="tr-text-metadata text-text-muted">
							{adds}
						</span>
					) : null}
				</div>
			</div>
			<div className="ml-auto flex shrink-0 flex-wrap items-center gap-8 self-center">
				<ExternalLink
					href={entry.npm}
					label={t("settings.extensionBrowse.npm")}
					testId="extension-browse-npm"
					sideProps={sideProps}
				/>
				{entry.repository ? (
					<ExternalLink
						href={entry.repository}
						label={t("settings.extensionBrowse.repository")}
						testId="extension-browse-repository"
						sideProps={sideProps}
					/>
				) : null}
				{entry.installed ? (
					<span
						data-testid="extension-browse-installed"
						className="flex items-center gap-4 tr-text-ui text-text-default"
					>
						<RiCheckLine aria-hidden className="size-14 text-feedback-success" />
						{t("settings.extensionBrowse.installed")}
					</span>
				) : (
					<Button
						variant="soft-primary"
						size="m"
						{...sideProps}
						aria-haspopup="dialog"
						data-testid="extension-browse-install"
						disabled={incompatible}
						onClick={() => onInstall(entry)}
					>
						{t("settings.extensionBrowse.install")}
					</Button>
				)}
			</div>
		</li>
	);
}

/** Install from a link…, the two galleries and the authoring guide: reachable in every Discover state. */
function DiscoverFooter({ onInstallFromLink }: { onInstallFromLink: () => void }) {
	const t = useT();
	return (
		<SettingsLine
			rowId="extension-browse-footer"
			settingId={SETTING.installPackage.id}
			testId="extension-browse-footer"
			className="flex flex-wrap items-center justify-between gap-x-16 gap-y-8 py-8"
		>
			<span className="flex flex-wrap items-center gap-x-8 gap-y-4">
				<span className="tr-text-metadata text-text-muted">
					{t("settings.extensionBrowse.footer.prompt")}
				</span>
				<Button
					variant="outline"
					size="m"
					tabIndex={0}
					aria-haspopup="dialog"
					data-testid="packages-install"
					onClick={onInstallFromLink}
				>
					{t("settings.extensionBrowse.installFromLink")}
				</Button>
			</span>
			<span className="flex flex-wrap items-center gap-x-12 gap-y-4">
				<ExternalLink
					href={EXTENSIONS_SHOWCASE_URL}
					label={t("settings.extensionBrowse.showcase")}
					testId="extensions-gallery-link"
				/>
				<ExternalLink
					href={PI_GALLERY_URL}
					label={t("settings.extensionBrowse.piGallery")}
					testId="packages-gallery-link"
				/>
				<ExternalLink
					href={AUTHORING_GUIDE_URL}
					label={t("settings.extensionBrowse.buildYourOwn")}
					testId="extension-browse-build"
				/>
			</span>
		</SettingsLine>
	);
}

export interface ExtensionBrowseProps {
	read: ExtensionBrowseRead;
	query: string;
	onQueryChange: (query: string) => void;
	onRetry: () => void;
	onInstall: (entry: ExtensionBrowseEntry) => void;
	onInstallFromLink: () => void;
}

export function ExtensionBrowse({
	read,
	query,
	onQueryChange,
	onRetry,
	onInstall,
	onInstallFromLink,
}: ExtensionBrowseProps) {
	const t = useT();
	const entries = read.status === "loaded" ? read.result.extensions : [];
	const shown = entries.filter((entry) => matchesBrowseQuery(entry, query));
	return (
		<div data-testid="settings-extension-browse" className="flex flex-col gap-12">
			<SettingsNotice variant="info" testId="extension-browse-trust">
				<span className="break-words">{t("settings.extensionBrowse.description")}</span>
			</SettingsNotice>
			<div
				data-setting-id={SETTING.extensionBrowse.id}
				data-status={read.status}
				className={SETTINGS_ROWS}
			>
				{read.status === "loading" ? <LoadingRegion rows={2} className="py-8" /> : null}
				{read.status === "failed" ? (
					<SettingsNotice
						variant="error"
						rowId="extension-browse-failed"
						testId="extension-browse-failed"
						action={
							<Button
								variant="outline"
								size="s"
								tabIndex={0}
								data-testid="extension-browse-retry"
								onClick={onRetry}
							>
								{t("common.retry")}
							</Button>
						}
					>
						<span className="flex flex-col gap-2 break-words">
							<span>
								{t(
									(read.code && FAILURE_COPY[read.code]) ??
										"settings.extensionBrowse.failed.unreachable",
								)}
							</span>
							<span className="text-text-muted">
								{t("settings.extensionBrowse.failed.installedWork")}
							</span>
						</span>
					</SettingsNotice>
				) : null}
				{read.status === "loaded" && entries.length === 0 ? (
					<SettingsLine
						rowId="extension-browse-empty"
						testId="extension-browse-empty"
						className="flex flex-col items-start gap-2 py-8"
					>
						<span className="tr-text-ui text-text-default">
							{t("settings.extensionBrowse.empty")}
						</span>
						<span className="tr-text-metadata text-text-muted">
							{t("settings.extensionBrowse.emptyHint")}
						</span>
						<ExternalLink
							href={AUTHORING_GUIDE_URL}
							label={t("settings.extensionBrowse.guide")}
							testId="extension-browse-guide"
						/>
					</SettingsLine>
				) : null}
				{read.status === "loaded" && entries.length > 0 ? (
					<>
						<SettingsLine
							rowId="extension-browse-search"
							className="border-border-muted border-b py-8"
						>
							<ExtensionSearchField
								testId="extension-browse-search"
								label={t("settings.extensionBrowse.searchLabel")}
								placeholder={t("settings.extensionBrowse.searchLabel")}
								value={query}
								onChange={onQueryChange}
							/>
						</SettingsLine>
						{shown.length === 0 ? (
							<p
								data-testid="extension-browse-no-match"
								className="px-8 py-8 tr-text-metadata text-text-muted"
							>
								{t("settings.extensionBrowse.noMatch", { query: query.trim() })}
							</p>
						) : (
							<SettingsList
								focusList="extension-browse"
								label={t("settings.extensionBrowse.title")}
								rowIds={shown.map((entry) => entry.name)}
								testId="extension-browse-list"
							>
								{shown.map((entry) => (
									<ExtensionBrowseCard key={entry.name} entry={entry} onInstall={onInstall} />
								))}
							</SettingsList>
						)}
					</>
				) : null}
			</div>
			<div className="border-border-muted border-t pt-4">
				<DiscoverFooter onInstallFromLink={onInstallFromLink} />
			</div>
		</div>
	);
}
