import * as ToastPrimitive from "@radix-ui/react-toast";
import { RiCloseLine as X } from "@remixicon/react";
import { useT } from "@thinkrail/locales/react";
import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";
import { IconButton } from "./button";
import { cn } from "./utils";

const ToastProvider = ToastPrimitive.Provider;

const toastPresses = new WeakSet<Event>();
const recordToastPress = (event: Event) => toastPresses.add(event);

function isToastPress(event: Event): boolean {
	return toastPresses.has(event);
}

function watchToastPresses(viewport: HTMLElement | null) {
	viewport?.addEventListener("pointerdown", recordToastPress, true);
	return () => viewport?.removeEventListener("pointerdown", recordToastPress, true);
}

function ToastViewport({
	className,
	label,
	...props
}: React.ComponentProps<typeof ToastPrimitive.Viewport>) {
	const t = useT();
	return (
		<ToastPrimitive.Viewport
			data-toast-viewport=""
			ref={watchToastPresses}
			label={label ?? t("common.notificationsRegion", { hotkey: "{hotkey}" })}
			className={cn(
				"fixed inset-x-0 top-safe-area-top z-[100] flex max-h-screen w-full flex-col gap-8 p-12 focus-visible:focus-ring-inset [@media(min-width:640px)_and_(min-height:500px)]:inset-x-auto [@media(min-width:640px)_and_(min-height:500px)]:top-auto [@media(min-width:640px)_and_(min-height:500px)]:right-0 [@media(min-width:640px)_and_(min-height:500px)]:bottom-0 [@media(min-width:640px)_and_(min-height:500px)]:w-[380px] [@media(min-width:640px)_and_(min-height:500px)]:max-w-[100vw]",
				className,
			)}
			{...props}
		/>
	);
}

const toastVariants = cva(
	"group pointer-events-auto relative flex w-full flex-col overflow-hidden rounded-sm border bg-container-elevated-bg p-12 text-text-default shadow-[var(--shadow-md)] data-[state=closed]:animate-[toast-out_120ms_ease-in] data-[state=open]:animate-[toast-in_150ms_ease-out] data-[swipe=cancel]:translate-x-0 data-[swipe=move]:translate-x-[var(--radix-toast-swipe-move-x)] data-[swipe=move]:transition-none data-[swipe=end]:animate-[toast-out_120ms_ease-in]",
	{
		variants: {
			variant: {
				error: "border-feedback-error-muted",
				success: "border-feedback-success-muted",
				warning: "border-feedback-warning-muted",
				info: "border-feedback-info-muted",
			},
		},
		defaultVariants: { variant: "info" },
	},
);

function Toast({
	className,
	variant,
	...props
}: React.ComponentProps<typeof ToastPrimitive.Root> & VariantProps<typeof toastVariants>) {
	return <ToastPrimitive.Root className={cn(toastVariants({ variant }), className)} {...props} />;
}

function ToastTitle({ className, ...props }: React.ComponentProps<typeof ToastPrimitive.Title>) {
	return <ToastPrimitive.Title className={cn("tr-title-compact", className)} {...props} />;
}

function ToastDescription({
	className,
	...props
}: React.ComponentProps<typeof ToastPrimitive.Description>) {
	return (
		<ToastPrimitive.Description
			className={cn("text-text-muted tr-text-ui [overflow-wrap:anywhere]", className)}
			{...props}
		/>
	);
}

function ToastAction({ className, ...props }: React.ComponentProps<typeof ToastPrimitive.Action>) {
	return <ToastPrimitive.Action className={className} {...props} />;
}

function ToastClose({ className, ...props }: React.ComponentProps<typeof ToastPrimitive.Close>) {
	const t = useT();
	return (
		<ToastPrimitive.Close asChild {...props}>
			<IconButton
				icon={X}
				label={t("common.dismiss")}
				className={cn("ml-auto shrink-0", className)}
			/>
		</ToastPrimitive.Close>
	);
}

export {
	isToastPress,
	Toast,
	ToastAction,
	ToastClose,
	ToastDescription,
	ToastProvider,
	ToastTitle,
	ToastViewport,
	toastVariants,
};
