import { RiCloseLine as Close } from "@remixicon/react";
import { useT } from "@thinkrail/locales/react";
import { Button, IconButton } from "@thinkrail/ui/button";
import { Toolbar } from "@thinkrail/ui/toolbar";
import { cn } from "@thinkrail/ui/utils";
import type { PasteConversion } from "./composerPaste";
import type { ComposerPasteState } from "./useComposerEditor";

export function ComposerPasteBar({
	offer,
	onConvert,
	onDismiss,
	className,
}: {
	offer: ComposerPasteState;
	onConvert: (kind: PasteConversion) => void;
	onDismiss: () => void;
	className?: string;
}) {
	const t = useT();
	return (
		<Toolbar
			data-testid="composer-paste-bar"
			aria-label={t("chat.composer.paste.label")}
			onMouseDown={(event) => event.preventDefault()}
			className={cn("flex flex-wrap items-center gap-4", className)}
		>
			<span aria-hidden className="shrink-0 text-text-muted tr-text-metadata">
				{t("chat.composer.paste.label")}
			</span>
			{offer.code ? (
				<Button
					variant="outline"
					size="s"
					data-testid="composer-paste-code"
					onClick={() => onConvert("code")}
				>
					{t("chat.composer.paste.code")}
				</Button>
			) : null}
			{offer.markdown ? (
				<Button
					variant="outline"
					size="s"
					data-testid="composer-paste-markdown"
					onClick={() => onConvert("markdown")}
				>
					{t("chat.composer.paste.markdown")}
				</Button>
			) : null}
			<IconButton
				icon={Close}
				size="s"
				data-testid="composer-paste-dismiss"
				label={t("chat.composer.paste.dismiss")}
				onClick={onDismiss}
			/>
		</Toolbar>
	);
}
