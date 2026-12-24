import * as DialogPrimitive from "@radix-ui/react-dialog";
import { RiCloseLine as X } from "@remixicon/react";
import { useT } from "@thinkrail/locales/react";
import type * as React from "react";
import { useRef, useSyncExternalStore } from "react";
import { IconButton } from "./button";
import { yieldEscapeToIme } from "./keyboard";
import { isToastPress } from "./toast";
import { cn } from "./utils";

const OPEN_MODAL_LAYER = '[data-modal-layer][data-state="open"]';

function subscribeModalLayers(onChange: () => void): () => void {
	const observer = new MutationObserver(onChange);
	observer.observe(document.body, {
		childList: true,
		subtree: true,
		attributes: true,
		attributeFilter: ["data-state"],
	});
	return () => observer.disconnect();
}

function modalLayerOpen(): boolean {
	return document.querySelector(OPEN_MODAL_LAYER) !== null;
}

function useModalLayerOpen(): boolean {
	return useSyncExternalStore(subscribeModalLayers, modalLayerOpen, () => false);
}

const Dialog = DialogPrimitive.Root;
const DialogTrigger = DialogPrimitive.Trigger;
const DialogClose = DialogPrimitive.Close;

function DialogOverlay({
	className,
	...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
	return (
		<DialogPrimitive.Overlay
			data-testid="dialog-overlay"
			data-modal-layer=""
			className={cn("fixed inset-0 z-50 bg-overlay", className)}
			{...props}
		/>
	);
}

export function keepOpenOnToast<E extends Event>(handler: ((event: E) => void) | undefined) {
	return (event: E) => {
		handler?.(event);
		const original = event instanceof CustomEvent ? event.detail?.originalEvent : undefined;
		const target = event.target;
		if (
			(original instanceof Event && isToastPress(original)) ||
			(target instanceof Element && target.closest("[data-toast-viewport]") !== null)
		) {
			event.preventDefault();
		}
	};
}

function useDialogFocusReturn({
	onOpenAutoFocus,
	onCloseAutoFocus,
	onFocusCapture,
}: Pick<
	React.ComponentProps<typeof DialogPrimitive.Content>,
	"onOpenAutoFocus" | "onCloseAutoFocus" | "onFocusCapture"
>) {
	const opened = useRef<{ content: EventTarget | null; opener: HTMLElement | null } | null>(null);
	const remember = (content: EventTarget | null, target: EventTarget | null) => {
		if (opened.current?.content === content) return;
		opened.current = {
			content,
			opener:
				target instanceof HTMLElement &&
				target !== document.body &&
				target !== document.documentElement
					? target
					: null,
		};
	};
	return {
		onOpenAutoFocus(event: Event) {
			remember(event.target, document.activeElement);
			onOpenAutoFocus?.(event);
		},
		onFocusCapture(event: React.FocusEvent<HTMLDivElement>) {
			remember(event.currentTarget, event.relatedTarget);
			onFocusCapture?.(event);
		},
		onCloseAutoFocus(event: Event) {
			onCloseAutoFocus?.(event);
			const record = opened.current;
			if (record?.content !== event.target) return;
			opened.current = null;
			const target = record.opener;
			if (event.defaultPrevented || !target?.isConnected) return;
			const active = document.activeElement;
			if (
				active &&
				active !== document.body &&
				active !== document.documentElement &&
				!(event.target instanceof Node && event.target.contains(active))
			)
				return;
			target.focus({ preventScroll: true });
			if (document.activeElement === target) event.preventDefault();
		},
	};
}

export type DialogSize =
	| "xs"
	| "sm"
	| "md"
	| "lg"
	| "xl"
	| "viewer"
	| "fit"
	| "fullscreen"
	| "settings"
	| "palette";

const FRAME = "h-[calc(100dvh-2*var(--space-24))] w-[calc(100%-2*var(--space-24))]";

const DIALOG_SIZE: Record<DialogSize, string> = {
	xs: "max-w-[24rem]",
	sm: "max-w-[28rem]",
	md: "max-w-[32rem]",
	lg: "max-w-[36rem]",
	xl: "max-w-[40rem]",
	viewer: "h-[90vh] w-[95vw] max-w-[95vw]",
	fit: "w-auto max-w-[95vw]",
	fullscreen: `${FRAME} max-w-none`,
	settings: `${FRAME} max-w-1028`,
	palette: "w-auto max-w-none translate-y-0 overflow-visible",
};

function DialogContent({
	className,
	children,
	size = "sm",
	hideClose = false,
	onEscapeKeyDown,
	onInteractOutside,
	onOpenAutoFocus,
	onCloseAutoFocus,
	onFocusCapture,
	...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
	hideClose?: boolean;
	size?: DialogSize;
}) {
	const t = useT();
	const focusReturn = useDialogFocusReturn({ onOpenAutoFocus, onCloseAutoFocus, onFocusCapture });
	return (
		<DialogPrimitive.Portal>
			<DialogOverlay />
			<DialogPrimitive.Content
				className={cn(
					"-translate-x-(--dialog-center) -translate-y-(--dialog-center) fixed top-(--dialog-center) left-(--dialog-center) z-50 flex max-h-[calc(100dvh-var(--space-32))] w-[calc(100%-var(--space-32))] flex-col gap-16 overflow-y-auto wrap-break-word rounded-lg border border-border-default bg-container-elevated-bg p-16 text-text-default shadow-[var(--shadow-lg)]",
					DIALOG_SIZE[size],
					className,
				)}
				data-size={size}
				onEscapeKeyDown={yieldEscapeToIme(onEscapeKeyDown)}
				onInteractOutside={keepOpenOnToast(onInteractOutside)}
				{...focusReturn}
				{...props}
			>
				{children}
				{hideClose ? null : (
					<DialogPrimitive.Close asChild>
						<IconButton icon={X} label={t("common.close")} className="absolute top-12 right-12" />
					</DialogPrimitive.Close>
				)}
			</DialogPrimitive.Content>
		</DialogPrimitive.Portal>
	);
}

function DialogPanel({
	className,
	onEscapeKeyDown,
	onInteractOutside,
	onOpenAutoFocus,
	onCloseAutoFocus,
	onFocusCapture,
	...props
}: React.ComponentProps<typeof DialogPrimitive.Content>) {
	const focusReturn = useDialogFocusReturn({ onOpenAutoFocus, onCloseAutoFocus, onFocusCapture });
	return (
		<DialogPrimitive.Content
			className={cn(
				"flex flex-col border-border-default bg-container-elevated-bg text-text-default outline-none",
				className,
			)}
			onEscapeKeyDown={yieldEscapeToIme(onEscapeKeyDown)}
			onInteractOutside={keepOpenOnToast(onInteractOutside)}
			{...focusReturn}
			{...props}
		/>
	);
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
	return <div className={cn("flex flex-col gap-4", className)} {...props} />;
}

function DialogFooter({ className, ...props }: React.ComponentProps<"div">) {
	return (
		<div
			className={cn(
				"flex flex-col-reverse gap-8 *:min-w-0 *:max-w-full sm:flex-row sm:flex-wrap sm:justify-end [&_[data-slot=button]]:min-h-fit [&_[data-slot=button]]:wrap-anywhere [&_[data-slot=button]]:whitespace-normal",
				className,
			)}
			{...props}
		/>
	);
}

function DialogTitle({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
	return (
		<DialogPrimitive.Title
			className={cn("wrap-anywhere pr-24 tr-title-dialog text-text-default", className)}
			{...props}
		/>
	);
}

function DialogDescription({
	className,
	...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
	return (
		<DialogPrimitive.Description
			className={cn("wrap-anywhere tr-text-ui text-text-muted", className)}
			{...props}
		/>
	);
}

export {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogPanel,
	DialogTitle,
	DialogTrigger,
	useModalLayerOpen,
};
