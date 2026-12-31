import { RiArrowRightUpLine, RiGlobalLine } from "@remixicon/react";
import type { CommandPort } from "@thinkrail/contracts";
import { type Translator, useT } from "@thinkrail/locales/react";
import { buttonVariants } from "@thinkrail/ui/button";
import { cn } from "@thinkrail/ui/utils";

const CHIP =
	"inline-flex h-16 items-center gap-2 whitespace-nowrap rounded-xs px-4 tr-code-text-small";

function addressLine(t: Translator, port: CommandPort): string {
	return port.listening ? port.url : t("resources.port.urlNotResponding", { url: port.url });
}

function chipDescription(t: Translator, lead: CommandPort, others: CommandPort[]): string {
	const head = lead.listening ? t("resources.port.open", { url: lead.url }) : null;
	if (others.length === 0) return head ?? t("resources.port.notResponding");
	return [head ?? addressLine(t, lead), ...others.map((port) => addressLine(t, port))].join("\n");
}

export function PortChip({
	ports,
	className,
}: {
	ports: readonly CommandPort[];
	className?: string;
}) {
	const t = useT();
	const lead = ports.find((port) => port.listening) ?? ports[0];
	if (!lead) return null;
	const others = ports.filter((port) => port !== lead);
	const description = chipDescription(t, lead, others);
	const chip = {
		"data-testid": "resource-port",
		"data-port": lead.port,
		"data-listening": lead.listening,
	};
	const label = t("resources.port.chip", { port: lead.port });
	return (
		<span
			title={description}
			className={cn("inline-flex min-w-0 items-center gap-4 justify-self-start", className)}
		>
			{lead.listening ? (
				<a
					{...chip}
					href={lead.url}
					target="_blank"
					rel="noopener noreferrer"
					tabIndex={0}
					aria-label={description}
					className={cn(
						CHIP,
						"bg-feedback-info-subtle text-feedback-info hover:bg-feedback-info-muted focus-visible:focus-ring",
					)}
				>
					{label}
					<RiArrowRightUpLine aria-hidden className="size-12 shrink-0" />
				</a>
			) : (
				<span {...chip} className={cn(CHIP, "text-text-subtle")}>
					{label}
					<span className="sr-only">{description}</span>
				</span>
			)}
			{others.length > 0 ? (
				<span aria-hidden className="text-text-subtle tr-text-metadata">
					{t("resources.port.more", { count: others.length })}
				</span>
			) : null}
		</span>
	);
}

export function PortAddresses({ ports }: { ports: readonly CommandPort[] }) {
	const t = useT();
	return (
		<ul data-testid="resource-preview-ports" className="px-12 pb-4 tr-code-text-small">
			{ports.map((port) => (
				<li
					key={port.port}
					data-port={port.port}
					data-listening={port.listening}
					className={cn("break-all", port.listening ? "text-feedback-info" : "text-text-subtle")}
				>
					{addressLine(t, port)}
				</li>
			))}
		</ul>
	);
}

export function PortOpenLinks({ ports }: { ports: readonly CommandPort[] }) {
	const t = useT();
	return ports
		.filter((port) => port.listening)
		.map((port) => (
			<a
				key={port.port}
				data-testid="resource-detail-open-port"
				data-port={port.port}
				href={port.url}
				target="_blank"
				rel="noopener noreferrer"
				tabIndex={0}
				title={port.url}
				className={buttonVariants({ variant: "outline", size: "m", className: "shrink-0" })}
			>
				<RiGlobalLine aria-hidden />
				{t("resources.port.openButton", { port: port.port })}
			</a>
		));
}
