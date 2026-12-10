import { RiArrowDownSLine, RiArrowRightSLine, RiInformationLine } from "@remixicon/react";
import {
	type ExtensionBrowseEntry,
	type ExtensionCatalogEntry,
	type PackageInstallResult,
	type PiPackageScope,
	type PiPackagesCatalog,
	parsePiPackageInput,
	type WsErrorCode,
} from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
import { type Translator, useT } from "@thinkrail/locales/react";
import { Button, IconButton } from "@thinkrail/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@thinkrail/ui/dialog";
import { isImeComposing } from "@thinkrail/ui/keyboard";
import { cn } from "@thinkrail/ui/utils";
import { Fragment, useId, useState } from "react";
import { SettingsChoice, SettingsNotice } from "@/settingsKit";
import { errorText, RequestTimeoutError, wsErrorCode } from "@/transport";
import {
	EXTENSIONS_SHOWCASE_URL,
	listingAddsLine,
	listingByline,
	PI_GALLERY_URL,
} from "./ExtensionBrowse";
import { CHIP_CLASS, packageChips } from "./PiPackagesSettings";

const INPUT_CLASS =
	"w-full min-w-0 rounded-sm border border-control-border-default bg-control-bg px-8 py-4 tr-code-text text-text-default placeholder:text-text-muted focus-visible:border-control-border-active focus-visible:focus-ring disabled:border-control-disabled-border disabled:bg-control-disabled-bg disabled:text-control-disabled-text";

/** A light reading of the source for the echo line only; the host is the validator. */
export function describeSource(t: Translator, raw: string): string | null {
	const { source } = parsePiPackageInput(raw);
	if (!source) return null;
	if (source.startsWith("npm:")) {
		const spec = source.slice(4).trim();
		const match = spec.match(/^(@?[^@]+(?:\/[^@]+)?)(?:@(.+))?$/);
		const name = match?.[1] ?? spec;
		const version = match?.[2];
		return version && /^\d+\.\d+\.\d+/.test(version)
			? t("settings.packages.installDialog.parsed.npmPinned", { name, version })
			: t("settings.packages.installDialog.parsed.npm", { name });
	}
	if (/^(git:|github:|https?:|ssh:|git@)/.test(source)) {
		return t("settings.packages.installDialog.parsed.git", {
			repo: source.replace(/^git:/, "").replace(/\.git$/, ""),
		});
	}
	return t("settings.packages.installDialog.parsed.local", { path: source });
}

export function sourceDisplayName(raw: string): string {
	const { source } = parsePiPackageInput(raw);
	if (source.startsWith("npm:")) {
		const spec = source.slice(4).trim();
		return spec.match(/^(@?[^@]+(?:\/[^@]+)?)(?:@(.+))?$/)?.[1] ?? spec;
	}
	const noRef = source
		.replace(/^git:/, "")
		.replace(/\.git$/, "")
		.replace(/[#@][^/]*$/, "");
	const last = noRef.split("/").filter(Boolean).at(-1);
	return last ?? source;
}

export interface InstallPreset {
	source: string;
	title: string;
	version?: string | undefined;
	author?: string | undefined;
	description?: string | undefined;
	halves?: readonly ExtensionBrowseEntry["halves"][number][] | undefined;
}

export type InstallStep =
	| { kind: "form" }
	| { kind: "confirm"; preset: InstallPreset }
	| { kind: "installing"; name: string }
	| { kind: "installed"; summary: PackageInstallResult }
	| { kind: "scopeUnsupported"; name: string }
	| {
			kind: "failed";
			name: string;
			message: string;
			details?: string;
			outcome: InstallFailureOutcome;
	  };

export function installedExtension(
	result: PackageInstallResult,
): ExtensionCatalogEntry | undefined {
	return result.installed === "extension" ? result.extension : undefined;
}

/** What the failure says about the settings: nothing changed, or the install may have landed anyway. */
export type InstallFailureOutcome = "nothingAdded" | "unknown" | "timedOut";

const NOTHING_ADDED_CODES: ReadonlySet<WsErrorCode> = new Set<WsErrorCode>([
	"PACKAGE_SOURCE_INVALID",
	"PACKAGE_OFFLINE",
	"PACKAGE_UNTRUSTED",
	"PACKAGE_INSTALL_FAILED",
	"PACKAGE_NOT_FOUND",
	"PACKAGE_REGISTRY_UNREACHABLE",
	"PACKAGE_SETTINGS_WRITE_FAILED",
]);

const INSTALL_FAILURE_KEYS: Partial<Record<WsErrorCode, MessageKey>> = {
	PACKAGE_NOT_FOUND: "settings.packages.installDialog.failedNotFound",
	PACKAGE_REGISTRY_UNREACHABLE: "settings.packages.installDialog.failedUnreachable",
	PACKAGE_INSTALL_FAILED: "settings.packages.installDialog.failedOther",
};

export function installFailureText(
	t: Translator,
	error: unknown,
): { message: string; details?: string } {
	if (error instanceof RequestTimeoutError) {
		return { message: t("settings.packages.installDialog.timedOut") };
	}
	const raw = errorText(error, t("settings.packages.actionFailed"));
	const code = wsErrorCode(error);
	const key = code === undefined ? undefined : INSTALL_FAILURE_KEYS[code];
	return key ? { message: t(key), details: raw } : { message: raw };
}

export function installFailureOutcome(error: unknown): InstallFailureOutcome {
	if (error instanceof RequestTimeoutError) return "timedOut";
	const code = wsErrorCode(error);
	return code !== undefined && NOTHING_ADDED_CODES.has(code) ? "nothingAdded" : "unknown";
}

/** Title and description of each step, rendered by the dialog chrome (Radix needs them inside the Dialog). */
export function installStepHeader(
	t: Translator,
	step: InstallStep,
): { title: string; description?: string } {
	switch (step.kind) {
		case "form":
			return {
				title: t("settings.packages.installDialog.title"),
				description: t("settings.packages.installDialog.description"),
			};
		case "installing":
			return {
				title: t("settings.packages.installDialog.installingTitle", { name: step.name }),
				description: t("settings.packages.installDialog.installingDescription"),
			};
		case "confirm":
			return {
				title: t("settings.packages.installDialog.confirmTitle", { name: step.preset.title }),
				description:
					listingByline(t, step.preset) ?? t("settings.packages.installDialog.confirmFrom"),
			};
		case "installed":
			return {
				title: t("settings.packages.installDialog.readyTitle", {
					name: installedExtension(step.summary)?.title ?? step.summary.name,
				}),
				description: t("settings.packages.installDialog.readyDescription"),
			};
		case "scopeUnsupported":
			return {
				title: t("settings.packages.installDialog.scopeUnsupportedTitle", { name: step.name }),
			};
		case "failed":
			return { title: t("settings.packages.installDialog.failedTitle", { name: step.name }) };
	}
}

function InstalledResult({
	summary,
	projectName,
}: {
	summary: PackageInstallResult;
	projectName: string | undefined;
}) {
	const t = useT();
	const extension = installedExtension(summary);
	const isExtension = summary.installed === "extension";
	const chips = isExtension
		? (extension?.tools ?? [])
		: [
				...packageChips(summary.resources),
				...summary.resources
					.filter((r) => r.type === "skills")
					.map((r) => t("settings.packages.skillChip", { name: r.displayName })),
				...summary.resources
					.filter((r) => r.type === "prompts")
					.map((r) => `/${r.displayName.replace(/\.md$/, "")}`),
			];
	return (
		<div className="flex flex-col gap-12">
			<span
				data-testid="install-package-kind"
				data-kind={isExtension ? "extension" : "package"}
				className="tr-text-ui text-text-default"
			>
				{t(
					isExtension
						? "settings.packages.installDialog.kind.extension"
						: "settings.packages.installDialog.kind.package",
				)}
			</span>
			<span className="flex flex-wrap gap-4" data-testid="install-package-chips">
				{chips.map((chip) => (
					<code key={chip} className={cn("tr-code-text-small", CHIP_CLASS)}>
						{chip}
					</code>
				))}
				{extension?.web ? (
					<span data-testid="install-package-cards" className={cn("tr-text-metadata", CHIP_CLASS)}>
						{t("settings.installedExtensions.chatCards")}
					</span>
				) : null}
			</span>
			{extension?.settings?.length ? (
				<div data-testid="install-package-settings" className="flex flex-col gap-8">
					{extension.settings.map((setting) => (
						<div
							key={setting.key}
							className="flex flex-col gap-2 border-border-default border-l-2 pl-12"
						>
							<span className="tr-text-ui text-text-default">{setting.title ?? setting.key}</span>
							{setting.description ? (
								<span className="tr-text-metadata text-text-muted">{setting.description}</span>
							) : null}
						</div>
					))}
				</div>
			) : null}
			{isExtension ? null : (
				<span className="tr-text-metadata text-text-muted" data-testid="install-package-applies">
					{summary.scope === "project"
						? projectName
							? t("settings.packages.installDialog.appliesOnly", { project: projectName })
							: t("settings.packages.installDialog.appliesOnlyThis")
						: t("settings.packages.installDialog.appliesAll")}
				</span>
			)}
		</div>
	);
}

export interface InstallPackageBodyProps {
	step: InstallStep;
	source: string;
	scope: PiPackageScope;
	catalog: PiPackagesCatalog | null;
	workspaceId: string | null;
	/** The active workspace's project, named in the scope choice and the result. */
	projectName: string | undefined;
	/** Links the ThinkRail extensions website too: only where the page has no Discover footer. */
	showcaseLink: boolean;
	onSourceChange: (source: string) => void;
	onScopeChange: (scope: PiPackageScope) => void;
	onSubmit: () => void;
	onCancel: () => void;
	onBack: () => void;
	onDone: () => void;
	onInstallGlobally: () => void;
}

/** The dialog's content, props-driven so each step renders without a portal. */
const SOURCE_EXAMPLES: readonly { key: MessageKey; example: string }[] = [
	{ key: "settings.packages.installDialog.sourceHelp.link", example: "https://pi.dev/packages/…" },
	{ key: "settings.packages.installDialog.sourceHelp.command", example: "pi install npm:…" },
	{ key: "settings.packages.installDialog.sourceHelp.npm", example: "@scope/name[@version]" },
	{
		key: "settings.packages.installDialog.sourceHelp.git",
		example: "https://github.com/owner/repo",
	},
	{ key: "settings.packages.installDialog.sourceHelp.local", example: "./tools or /abs/path" },
];

function SourceHelp() {
	const t = useT();
	return (
		<div data-testid="install-package-source-help-content" className="flex flex-col gap-6 py-2">
			<span className="text-text-default">
				{t("settings.packages.installDialog.sourceHelp.title")}
			</span>
			<div className="grid grid-cols-[auto_1fr] items-baseline gap-x-12 gap-y-4 text-text-muted">
				{SOURCE_EXAMPLES.map(({ key, example }) => (
					<Fragment key={key}>
						<span className="whitespace-nowrap">{t(key)}</span>
						<code className="tr-code-text-small whitespace-nowrap text-text-default">
							{example}
						</code>
					</Fragment>
				))}
			</div>
		</div>
	);
}

function GalleryLinks({ showcase }: { showcase: boolean }) {
	const t = useT();
	const links = [
		...(showcase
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
			href: PI_GALLERY_URL,
			label: t("settings.packages.gallery"),
		},
	];
	return (
		<span className="flex flex-wrap items-center gap-x-12 gap-y-4 self-center sm:mr-auto">
			{links.map((link) => (
				<a
					key={link.testId}
					tabIndex={0}
					data-testid={link.testId}
					href={link.href}
					target="_blank"
					rel="noopener noreferrer"
					className="tr-text-metadata text-primary underline underline-offset-2 focus-visible:focus-ring"
				>
					{link.label} ↗
				</a>
			))}
		</span>
	);
}

function FailureDetails({ details }: { details: string }) {
	const t = useT();
	const [open, setOpen] = useState(false);
	const id = useId();
	return (
		<div className="flex flex-col gap-4">
			<Button
				variant="ghost"
				size="s"
				className="self-start"
				iconLeft={open ? RiArrowDownSLine : RiArrowRightSLine}
				aria-expanded={open}
				aria-controls={id}
				data-testid="install-package-error-details-toggle"
				onClick={() => setOpen((value) => !value)}
			>
				{t("settings.packages.installDialog.failedDetails")}
			</Button>
			{open ? (
				<pre
					id={id}
					data-testid="install-package-error-details"
					className="max-h-160 select-text overflow-auto whitespace-pre-wrap break-words rounded-sm border border-border-muted bg-container-workspace-bg p-8 tr-code-text-small text-text-muted"
				>
					{details}
				</pre>
			) : null}
		</div>
	);
}

export function InstallPackageBody({
	step,
	source,
	scope,
	catalog,
	workspaceId,
	projectName,
	showcaseLink,
	onSourceChange,
	onScopeChange,
	onSubmit,
	onCancel,
	onBack,
	onDone,
	onInstallGlobally,
}: InstallPackageBodyProps) {
	const t = useT();
	const sourceInputId = useId();
	const projectAvailable = workspaceId !== null && catalog?.projectTrusted === true;
	const effectiveScope: PiPackageScope = projectAvailable ? scope : "user";
	const trimmed = parsePiPackageInput(source).source;
	const name = sourceDisplayName(trimmed);
	const echo = describeSource(t, source);
	const confirmAdds =
		step.kind === "confirm" && step.preset.halves ? listingAddsLine(t, step.preset.halves) : null;
	const scopeHintPath =
		effectiveScope === "project"
			? (catalog?.projectSettingsPath ?? "")
			: (catalog?.settingsPath ?? "");
	return (
		<div data-testid="install-package-body" data-step={step.kind} className="flex flex-col gap-16">
			{step.kind === "form" ? (
				<>
					<div className="flex flex-col gap-12">
						<div className="flex flex-col gap-4">
							<span className="flex items-center gap-4">
								<label htmlFor={sourceInputId} className="tr-text-ui text-text-default">
									{t("settings.packages.installDialog.sourceLabel")}
								</label>
								<IconButton
									variant="ghost"
									size="s"
									icon={RiInformationLine}
									label={t("settings.packages.installDialog.sourceHelpLabel")}
									data-testid="install-package-source-help"
									tooltip={<SourceHelp />}
									tooltipSide="right"
									tooltipAlign="start"
								/>
							</span>
							<input
								id={sourceInputId}
								data-testid="install-package-source"
								className={INPUT_CLASS}
								value={source}
								placeholder={t("settings.packages.installDialog.sourcePlaceholder")}
								spellCheck={false}
								autoComplete="off"
								onChange={(event) => onSourceChange(event.currentTarget.value)}
								onKeyDown={(event) => {
									if (isImeComposing(event.nativeEvent)) return;
									if (event.key === "Enter" && trimmed) onSubmit();
								}}
							/>
							{echo ? (
								<span
									data-testid="install-package-echo"
									className="tr-text-metadata text-text-default"
								>
									{echo}
								</span>
							) : null}
						</div>
						<div className="flex flex-col gap-4">
							<span className="tr-text-ui text-text-default">
								{t("settings.packages.installDialog.scopeLabel")}
							</span>
							<div className="flex">
								<SettingsChoice<PiPackageScope>
									label={t("settings.packages.installDialog.scopeLabel")}
									testId="install-package-scope"
									value={effectiveScope}
									onSelect={onScopeChange}
									options={[
										{
											id: "user",
											label: t("settings.packages.installDialog.scope.user"),
											testId: "install-package-scope-user",
										},
										{
											id: "project",
											label: projectName
												? t("settings.packages.installDialog.scope.project", {
														project: projectName,
													})
												: t("settings.packages.installDialog.scope.projectThis"),
											testId: "install-package-scope-project",
											disabled: !projectAvailable,
										},
									]}
								/>
							</div>
							<span className="tr-text-metadata text-text-muted">
								{!projectAvailable && workspaceId === null
									? t("settings.packages.installDialog.scopeNeedsWorkspace")
									: !projectAvailable
										? t("settings.packages.installDialog.scopeNeedsTrust")
										: effectiveScope === "project"
											? t("settings.packages.installDialog.scopeHintProject", {
													path: scopeHintPath,
												})
											: t("settings.packages.installDialog.scopeHintUser", {
													path: scopeHintPath,
												})}
							</span>
						</div>
					</div>
					<DialogFooter>
						<GalleryLinks showcase={showcaseLink} />
						<Button variant="outline" onClick={onCancel}>
							{t("common.cancel")}
						</Button>
						<Button data-testid="install-package-submit" disabled={!trimmed} onClick={onSubmit}>
							{t("settings.packages.installDialog.submit", { name: name || "…" })}
						</Button>
					</DialogFooter>
				</>
			) : null}
			{step.kind === "installing" ? (
				<div
					data-testid="install-package-progress"
					role="progressbar"
					aria-label={t("settings.packages.installDialog.installingTitle", { name: step.name })}
					className="h-4 w-full overflow-hidden rounded-full bg-control-bg-selected"
				>
					<div className="h-full w-2/5 rounded-full bg-primary motion-safe:animate-working" />
				</div>
			) : null}
			{step.kind === "confirm" ? (
				<>
					<div className="flex flex-col gap-12">
						{step.preset.description ? (
							<span className="tr-text-ui text-text-default">{step.preset.description}</span>
						) : null}
						{confirmAdds ? (
							<span
								data-testid="install-package-confirm-adds"
								className="tr-text-ui text-text-default"
							>
								{confirmAdds}
							</span>
						) : null}
						<code
							data-testid="install-package-confirm-source"
							className="rounded-sm bg-control-bg px-8 py-4 tr-code-text-small text-text-default break-all"
						>
							{step.preset.source}
						</code>
						<SettingsNotice variant="warning" testId="install-package-confirm-trust">
							<span className="break-words">
								{t("settings.packages.installDialog.confirmTrust")}
							</span>
						</SettingsNotice>
					</div>
					<DialogFooter>
						<Button variant="outline" onClick={onCancel}>
							{t("common.cancel")}
						</Button>
						<Button data-testid="install-package-confirm" onClick={onSubmit}>
							{t("settings.packages.installDialog.confirm")}
						</Button>
					</DialogFooter>
				</>
			) : null}
			{step.kind === "installed" ? (
				<>
					<InstalledResult summary={step.summary} projectName={projectName} />
					<DialogFooter>
						<Button data-testid="install-package-done" onClick={onDone}>
							{t("common.done")}
						</Button>
					</DialogFooter>
				</>
			) : null}
			{step.kind === "scopeUnsupported" ? (
				<>
					<SettingsNotice variant="info" testId="install-package-scope-unsupported">
						<span className="break-words">
							{t("settings.packages.installDialog.scopeUnsupported")}
						</span>
					</SettingsNotice>
					<DialogFooter>
						<Button variant="outline" data-testid="install-package-back" onClick={onBack}>
							{t("common.back")}
						</Button>
						<Button data-testid="install-package-install-globally" onClick={onInstallGlobally}>
							{t("settings.packages.installDialog.installGlobally")}
						</Button>
					</DialogFooter>
				</>
			) : null}
			{step.kind === "failed" ? (
				<>
					<div className="flex flex-col gap-8">
						<SettingsNotice variant="error" testId="install-package-error">
							<span className="break-words">{step.message}</span>
						</SettingsNotice>
						{step.details ? <FailureDetails details={step.details} /> : null}
						{step.outcome === "timedOut" ? null : (
							<span className="tr-text-metadata text-text-muted">
								{step.outcome === "nothingAdded"
									? t("settings.packages.installDialog.failedNothingAdded")
									: t("settings.packages.installDialog.failedCheckList")}
							</span>
						)}
					</div>
					<DialogFooter>
						<Button variant="outline" data-testid="install-package-back" onClick={onBack}>
							{t("common.back")}
						</Button>
						<Button data-testid="install-package-retry" onClick={onSubmit}>
							{t("common.retry")}
						</Button>
					</DialogFooter>
				</>
			) : null}
		</div>
	);
}

export interface InstallPackageDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	catalog: PiPackagesCatalog | null;
	/** `null` when no workspace is active: the repository scope is then unavailable. */
	workspaceId: string | null;
	projectName?: string | undefined;
	install: (request: { source: string; scope: PiPackageScope }) => Promise<PackageInstallResult>;
	preset?: InstallPreset | null | undefined;
	showcaseLink: boolean;
}

export function InstallPackageDialog({
	open,
	onOpenChange,
	catalog,
	workspaceId,
	projectName,
	install,
	preset,
	showcaseLink,
}: InstallPackageDialogProps) {
	const t = useT();
	const [source, setSource] = useState(preset?.source ?? "");
	const [scope, setScope] = useState<PiPackageScope>("user");
	const [step, setStep] = useState<InstallStep>(
		preset ? { kind: "confirm", preset } : { kind: "form" },
	);

	const projectAvailable = workspaceId !== null && catalog?.projectTrusted === true;
	const effectiveScope: PiPackageScope = projectAvailable ? scope : "user";
	const trimmed = parsePiPackageInput(source).source;
	const name = sourceDisplayName(trimmed);
	const header = installStepHeader(t, step);

	const close = (next: boolean) => {
		if (step.kind === "installing") return;
		onOpenChange(next);
		if (!next) {
			setStep({ kind: "form" });
			setSource("");
		}
	};

	const submit = async (requested: PiPackageScope = effectiveScope) => {
		if (!trimmed) return;
		const label = preset && source.trim() === preset.source ? preset.title : name;
		const target = step.kind === "confirm" || step.kind === "scopeUnsupported" ? "user" : requested;
		setStep({ kind: "installing", name: label });
		try {
			const summary = await install({ source: source.trim(), scope: target });
			setStep({ kind: "installed", summary });
		} catch (error) {
			if (wsErrorCode(error) === "EXTENSION_SCOPE_UNSUPPORTED") {
				setStep({ kind: "scopeUnsupported", name: label });
				return;
			}
			setStep({
				kind: "failed",
				name: label,
				...installFailureText(t, error),
				outcome: installFailureOutcome(error),
			});
		}
	};

	return (
		<Dialog open={open} onOpenChange={close}>
			<DialogContent data-testid="install-package-dialog" className="max-w-[30rem]">
				<DialogHeader>
					<DialogTitle>{header.title}</DialogTitle>
					{header.description ? <DialogDescription>{header.description}</DialogDescription> : null}
				</DialogHeader>
				<InstallPackageBody
					step={step}
					source={source}
					scope={scope}
					catalog={catalog}
					workspaceId={workspaceId}
					projectName={projectName}
					showcaseLink={showcaseLink}
					onSourceChange={(next) => {
						setSource(next);
						if (parsePiPackageInput(next).local) setScope("project");
					}}
					onScopeChange={setScope}
					onSubmit={() => void submit()}
					onCancel={() => close(false)}
					onBack={() => setStep({ kind: "form" })}
					onDone={() => close(false)}
					onInstallGlobally={() => {
						setScope("user");
						void submit("user");
					}}
				/>
			</DialogContent>
		</Dialog>
	);
}
