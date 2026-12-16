import {
	RiCheckLine as Check,
	RiArrowDownSLine as ChevronDown,
	RiCollapseVerticalLine as Collapse,
	RiFileCopyLine as Copy,
	RiExpandVerticalLine as Expand,
	RiSparkling2Line as Suggest,
} from "@remixicon/react";
import { useT } from "@thinkrail/locales/react";
import { InlineButton } from "@thinkrail/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuTrigger,
} from "@thinkrail/ui/dropdown-menu";
import { useEffect, useState } from "react";
import { copyText } from "@/lib";
import {
	CODE_LANGUAGE_CHOICES,
	type ComposerCodeAction,
	type ComposerCodeInfo,
	PLAIN_CODE,
} from "./composerCode";

const TOOLS =
	"pointer-events-auto flex min-w-0 items-center gap-2 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 in-data-[code-folded]:opacity-100 in-data-[code=active]:opacity-100";
const NARROW_ICON = "[&>svg]:hidden @max-xs:[&>svg]:block";
const NARROW_LABEL = "@max-xs:sr-only";

export function ComposerCodeHeader({
	element,
	info,
	onAction,
	getText,
	onFocus,
	onMenuClose,
}: {
	element: HTMLElement;
	info: ComposerCodeInfo;
	onAction: (element: HTMLElement, action: ComposerCodeAction) => void;
	getText: (element: HTMLElement) => string;
	onFocus: () => void;
	onMenuClose: () => void;
}) {
	const t = useT();
	const [copied, setCopied] = useState(false);
	useEffect(() => {
		if (!copied) return;
		const timer = setTimeout(() => setCopied(false), 1200);
		return () => clearTimeout(timer);
	}, [copied]);
	const { suggestion, collapsed } = info;
	const suggested = CODE_LANGUAGE_CHOICES.find(({ id }) => id === suggestion)?.label;
	const language = info.label || t("chat.composer.code.language");
	const tabIndex = info.active ? 0 : -1;
	return (
		<fieldset
			aria-label={t("chat.composer.code.label")}
			onMouseDown={(event) => event.preventDefault()}
			onFocus={onFocus}
			className="m-0 flex min-w-0 items-center gap-4 border-0 p-0"
		>
			<span className="pointer-events-auto flex min-w-0 max-w-1/2">
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<InlineButton
							iconRight={ChevronDown}
							tabIndex={tabIndex}
							data-testid="composer-code-language"
							aria-label={t("chat.composer.code.languageCurrent", { language })}
							className="min-w-0"
						>
							<span className="truncate">{language}</span>
						</InlineButton>
					</DropdownMenuTrigger>
					<DropdownMenuContent
						align="start"
						onCloseAutoFocus={(event) => {
							event.preventDefault();
							onMenuClose();
						}}
					>
						<DropdownMenuRadioGroup
							value={info.language ?? ""}
							onValueChange={(id) => onAction(element, { kind: "language", language: id })}
						>
							<DropdownMenuRadioItem value={PLAIN_CODE}>
								{t("chat.composer.code.plain")}
							</DropdownMenuRadioItem>
							{CODE_LANGUAGE_CHOICES.map(({ id, label }) => (
								<DropdownMenuRadioItem key={id} value={id}>
									{label}
								</DropdownMenuRadioItem>
							))}
						</DropdownMenuRadioGroup>
					</DropdownMenuContent>
				</DropdownMenu>
			</span>
			<span className="flex-1" />
			<span data-testid="composer-code-tools" className={TOOLS}>
				{suggestion && suggested ? (
					<InlineButton
						iconLeft={Suggest}
						tabIndex={tabIndex}
						data-testid="composer-code-suggest"
						className="min-w-0"
						onClick={() => onAction(element, { kind: "language", language: suggestion })}
					>
						<span className={`truncate ${NARROW_LABEL}`}>
							{t("chat.composer.code.suggest", { language: suggested })}
						</span>
					</InlineButton>
				) : null}
				<InlineButton
					iconLeft={copied ? Check : Copy}
					tabIndex={tabIndex}
					className={NARROW_ICON}
					onClick={() => {
						void copyText(getText(element)).then((done) => setCopied(done));
					}}
				>
					<span className={NARROW_LABEL}>
						{copied ? t("common.copied") : t("chat.composer.code.copy")}
					</span>
				</InlineButton>
				<InlineButton
					iconLeft={collapsed ? Expand : Collapse}
					tabIndex={tabIndex}
					aria-expanded={!collapsed}
					data-testid="composer-code-collapse"
					className={NARROW_ICON}
					onClick={() => onAction(element, { kind: collapsed ? "expand" : "collapse" })}
				>
					<span className={NARROW_LABEL}>
						{collapsed ? t("chat.composer.code.expand") : t("chat.composer.code.collapse")}
					</span>
				</InlineButton>
			</span>
		</fieldset>
	);
}
