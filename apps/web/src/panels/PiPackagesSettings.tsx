import { RiFileCodeLine } from "@remixicon/react";
import type {
	PiLooseExtension,
	PiPackageResource,
	PiPackageResourceType,
	PiPackageScope,
	PiPackageSummary,
} from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
import { useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import { Switch } from "@thinkrail/ui/switch";
import { cn } from "@thinkrail/ui/utils";
import {
	SETTINGS_ROW_FOCUS,
	SETTINGS_ROW_INSET,
	SETTINGS_TAG,
	SettingsNotice,
	useSettingsListRow,
} from "@/settingsKit";

/** `rowKey` is the row the action came from — what the page marks busy or shows an error on. */
export type PiPackageAction =
	| { kind: "togglePackage"; rowKey: string; target: PiPackageSummary; enabled: boolean }
	| {
			kind: "toggleResource";
			rowKey: string;
			path: string;
			type: PiPackageResourceType;
			scope: PiPackageScope;
			enabled: boolean;
	  }
	| { kind: "update"; rowKey: string; target: PiPackageSummary }
	| { kind: "reveal"; rowKey: string; path: string }
	| { kind: "remove"; rowKey: string; target: PiPackageSummary };

/** The key a row's transient state (busy, error) hangs on. */
export function piPackageKey(target: { scope: PiPackageScope; source: string }): string {
	return `${target.scope}\0${target.source}`;
}

export const CHIP_CLASS = "rounded-full bg-control-bg-selected px-8 text-text-muted";

export const KIND_LABEL: Record<PiPackageSummary["kind"], MessageKey> = {
	npm: "settings.packages.kind.npm",
	git: "settings.packages.kind.git",
	local: "settings.packages.kind.local",
};
const SCOPE_LABEL: Record<PiPackageScope, MessageKey> = {
	user: "settings.packages.scope.user",
	project: "settings.packages.scope.project",
};

/** The tool and `/command` names one loaded extension registered. */
export function resourceChips(resource: { tools?: string[]; commands?: string[] }): string[] {
	return [...(resource.tools ?? []), ...(resource.commands ?? []).map((command) => `/${command}`)];
}

export function packageChips(resources: readonly PiPackageResource[]): string[] {
	return resources
		.filter((resource) => resource.type === "extensions" && resource.enabled)
		.flatMap(resourceChips);
}

function Chips({ chips, dim }: { chips: readonly string[]; dim: boolean }) {
	if (chips.length === 0) return null;
	return (
		<span className="flex flex-wrap gap-4">
			{chips.map((chip) => (
				<code
					key={chip}
					data-testid={`package-chip-${chip}`}
					className={cn("tr-code-text-small", CHIP_CLASS, dim && "text-text-subtle")}
				>
					{chip}
				</code>
			))}
		</span>
	);
}

function looseRowId(entry: { path: string }): string {
	return `file:${entry.path}`;
}

/** A hand-added extension file: ThinkRail did not install it, so it has no Update or Remove. */
export function LooseRow({
	entry,
	busy,
	error,
	onAction,
}: {
	entry: PiLooseExtension;
	busy: boolean;
	error: string | undefined;
	onAction: (action: PiPackageAction) => void;
}) {
	const t = useT();
	const { rowProps, sideProps } = useSettingsListRow(looseRowId(entry));
	const off = !entry.enabled;
	const reveal = () => onAction({ kind: "reveal", rowKey: entry.path, path: entry.path });
	return (
		<li
			{...rowProps}
			data-testid="loose-extension-row"
			data-enabled={off ? "false" : "true"}
			data-path={entry.path}
			data-scope={entry.scope}
			className={cn(
				"flex flex-col gap-4 border-border-muted border-b py-6 last:border-b-0",
				SETTINGS_ROW_INSET,
				SETTINGS_ROW_FOCUS,
			)}
		>
			<div className="flex items-center gap-12">
				<span
					aria-hidden
					className="flex size-32 shrink-0 items-center justify-center rounded-sm bg-control-bg text-text-muted"
				>
					<RiFileCodeLine className="size-16" />
				</span>
				<span className="flex min-w-0 flex-1 flex-col gap-2 px-4 py-2">
					<span className="flex min-w-0 max-w-full flex-wrap items-center gap-x-8 gap-y-4">
						<span
							className={cn(
								"wrap-anywhere tr-code-text",
								off ? "text-text-muted" : "text-text-default",
							)}
						>
							{entry.displayName}
						</span>
						<span className={cn(SETTINGS_TAG, "text-text-muted")}>
							{t("settings.packages.kind.file")}
						</span>
						<span className={cn(SETTINGS_TAG, "text-text-muted")}>
							{t(SCOPE_LABEL[entry.scope])}
						</span>
					</span>
					<span
						className={cn(
							"wrap-anywhere tr-text-metadata",
							off ? "text-text-subtle" : "text-text-muted",
						)}
					>
						<span className="tr-code-text-small">{entry.path}</span>
						{` · ${t("settings.packages.looseHint")}`}
					</span>
					<Chips chips={resourceChips(entry)} dim={off} />
				</span>
				<div className="flex shrink-0 items-center gap-8">
					<Button
						variant="outline"
						size="s"
						{...sideProps}
						data-testid="loose-extension-reveal"
						disabled={busy}
						onClick={reveal}
					>
						{t("settings.packages.openFolder")}
					</Button>
					<Switch
						checked={entry.enabled}
						label={t("settings.packages.enableResource", { name: entry.displayName })}
						testId="loose-extension-toggle"
						{...sideProps}
						disabled={busy}
						onCheckedChange={(enabled) =>
							onAction({
								kind: "toggleResource",
								rowKey: entry.path,
								path: entry.path,
								type: "extensions",
								scope: entry.scope,
								enabled,
							})
						}
					/>
				</div>
			</div>
			{!off && entry.error ? (
				<SettingsNotice variant="error" testId="package-load-error" className="mt-4">
					<span className="break-words">
						{t("settings.packages.failedToLoad", { error: entry.error })}
					</span>
				</SettingsNotice>
			) : null}
			{error ? (
				<SettingsNotice variant="error" testId="package-action-error" className="mt-4">
					{error}
				</SettingsNotice>
			) : null}
		</li>
	);
}

export const EXTENSIONS_SHOWCASE_URL = "https://thinkrail.ai/extensions/";

export function GalleryLinks({ extensions }: { extensions: boolean }) {
	const t = useT();
	const links = [
		...(extensions
			? [
					{
						testId: "extensions-gallery-link",
						href: EXTENSIONS_SHOWCASE_URL,
						label: t("settings.extensions.gallery"),
					},
				]
			: []),
		{
			testId: "packages-gallery-link",
			href: "https://pi.dev/packages",
			label: t("settings.packages.gallery"),
		},
	];
	return links.map((link) => (
		<a
			key={link.testId}
			data-testid={link.testId}
			href={link.href}
			target="_blank"
			rel="noopener noreferrer"
			tabIndex={0}
			className="tr-text-metadata text-primary underline underline-offset-2 focus-visible:focus-ring"
		>
			{link.label} ↗
		</a>
	));
}
