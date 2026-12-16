import { useT } from "@thinkrail/locales/react";
import { isImeComposing } from "@thinkrail/ui/keyboard";
import { cn } from "@thinkrail/ui/utils";
import type { Ref } from "react";

interface PreviewImage {
	id: string;
	name: string;
	width?: number | undefined;
	height?: number | undefined;
}

interface PreviewFile {
	id: string;
	name: string;
	copied?: string | undefined;
}

export function ComposerPreview({
	ref,
	text,
	images,
	files,
	pending,
	onClose,
	className,
}: {
	ref?: Ref<HTMLElement>;
	text: string;
	images: readonly PreviewImage[];
	files: readonly PreviewFile[];
	pending: number;
	onClose: () => void;
	className?: string;
}) {
	const t = useT();
	const attached = images.length > 0 || files.length > 0 || pending > 0;
	return (
		<section
			ref={ref}
			data-testid="composer-preview"
			data-composer-preview
			aria-label={t("chat.composer.preview.title")}
			tabIndex={-1}
			onKeyDown={(event) => {
				if (event.key !== "Escape" || isImeComposing(event.nativeEvent)) return;
				if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
				event.preventDefault();
				event.stopPropagation();
				onClose();
			}}
			className={cn(
				"flex min-h-0 flex-col overflow-y-auto rounded-sm tr-text-ui outline-none focus-visible:focus-ring-inset",
				className,
			)}
		>
			<div className="sticky top-0 flex items-center justify-between gap-8 border-border-muted border-b bg-control-bg px-12 py-4 tr-text-metadata">
				<span className="truncate text-text-default">{t("chat.composer.preview.title")}</span>
				<span className="shrink-0 text-text-muted">{t("chat.composer.preview.readOnly")}</span>
			</div>
			<div
				data-testid="composer-preview-text"
				className="whitespace-pre-wrap px-12 py-8 tr-code-text text-text-default [overflow-wrap:anywhere]"
			>
				{text}
			</div>
			{text ? null : (
				<p className="px-12 pb-8 text-text-muted">{t("chat.composer.preview.empty")}</p>
			)}
			{attached ? (
				<ul
					aria-label={t("chat.composer.preview.attachments")}
					className="flex flex-col gap-2 border-border-muted border-t px-12 py-8 tr-text-metadata"
				>
					{images.map((image) => (
						<li
							key={image.id}
							data-testid="composer-preview-attachment"
							data-kind="image"
							className="flex min-w-0 items-baseline gap-8"
						>
							<span className="truncate text-text-default">{image.name}</span>
							<span className="shrink-0 text-text-muted">
								{image.width && image.height
									? t("chat.composer.preview.imageSize", {
											width: image.width,
											height: image.height,
										})
									: t("chat.composer.preview.image")}
							</span>
						</li>
					))}
					{files.map((file) => (
						<li
							key={file.id}
							data-testid="composer-preview-attachment"
							data-kind="file"
							className="flex min-w-0 items-baseline gap-8"
						>
							<span className="shrink-0 text-text-default">{file.name}</span>
							<span className="truncate text-text-muted">
								{file.copied ?? t("chat.composer.preview.pathPending")}
							</span>
						</li>
					))}
					{pending > 0 ? (
						<li className="text-text-muted">
							{t("chat.promptImages.attaching", { count: pending })}
						</li>
					) : null}
				</ul>
			) : null}
		</section>
	);
}
