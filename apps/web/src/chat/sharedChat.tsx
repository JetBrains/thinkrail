import { RiEyeLine, RiShieldUserLine } from "@remixicon/react";
import type { MessageAuthor, PresenceViewer } from "@thinkrail/contracts";
import { type Translator, useT } from "@thinkrail/locales/react";
import { IconTooltip } from "@thinkrail/ui/tooltip";
import { cn } from "@thinkrail/ui/utils";
import { createContext, useContext } from "react";

/** The person this connection acts for, so a shared chat names everyone else's messages but not its own. */
export const ChatSelfContext = createContext<string | null>(null);

export function authorText(t: Translator, author: MessageAuthor): string {
	return author.device
		? t("share.authorDevice", { name: author.name, device: author.device })
		: author.name;
}

/** Who sent a user message, above its bubble, when that is someone other than this connection's person. */
export function AuthorLine({ author }: { author: MessageAuthor | undefined }) {
	const t = useT();
	const self = useContext(ChatSelfContext);
	if (!author || author.personId === self) return null;
	return (
		<span
			data-testid="message-author"
			data-person={author.personId}
			className="max-w-full truncate px-4 pb-2 text-text-muted tr-text-metadata"
		>
			{authorText(t, author)}
		</span>
	);
}

/** Who answered a question or dialog on a tool call, under its card. */
export function AnsweredBy({
	author,
	className,
}: {
	author: MessageAuthor | undefined;
	className?: string;
}) {
	const t = useT();
	if (!author) return null;
	return (
		<p
			data-testid="answered-by"
			className={cn("truncate text-text-muted tr-text-metadata", className)}
		>
			{t("share.answeredBy", { name: authorText(t, author) })}
		</p>
	);
}

const initialOf = (name: string): string => [...name.trim()][0]?.toUpperCase() ?? "?";

function viewerName(t: Translator, viewer: PresenceViewer): string {
	return viewer.name || t("share.owner");
}

/** The other people looking at this chat, as initials in the chat header. */
export function ChatPeople({ viewers }: { viewers: readonly PresenceViewer[] }) {
	const t = useT();
	if (viewers.length === 0) return null;
	const names = viewers.map((viewer) => viewerName(t, viewer)).join(", ");
	return (
		<IconTooltip label={t("share.viewers", { names })}>
			<span
				data-testid="chat-people"
				role="img"
				aria-label={t("share.viewers", { names })}
				className="flex shrink-0 items-center gap-2"
			>
				{viewers.map((viewer) => (
					<span
						key={viewer.id}
						data-testid="chat-person"
						data-name={viewerName(t, viewer)}
						data-typing={viewer.typing || undefined}
						className={cn(
							"flex size-20 items-center justify-center rounded-full bg-primary-subtle text-primary tr-text-metadata",
							viewer.typing && "ring-2 ring-primary-soft",
						)}
					>
						{initialOf(viewerName(t, viewer))}
					</span>
				))}
			</span>
		</IconTooltip>
	);
}

/** "Olya is typing…" above the composer, for the other people typing in this chat. */
export function TypingLine({ viewers }: { viewers: readonly PresenceViewer[] }) {
	const t = useT();
	const typing = viewers.filter((viewer) => viewer.typing).map((viewer) => viewerName(t, viewer));
	if (typing.length === 0) return null;
	return (
		<p
			data-testid="chat-typing"
			aria-live="polite"
			className="mx-12 mb-4 shrink-0 truncate text-text-muted tr-text-metadata"
		>
			{t("share.typing", { count: typing.length, names: typing.join(", ") })}
		</p>
	);
}

/** In place of the composer for someone who may only read this chat. */
export function ViewOnlyNotice() {
	const t = useT();
	return (
		<p
			data-testid="chat-view-only"
			className="mx-12 mb-12 flex shrink-0 items-center gap-8 rounded-sm border border-border-muted bg-container-elevated-bg px-12 py-8 text-text-muted tr-text-ui"
		>
			<RiEyeLine aria-hidden className="size-16 shrink-0" />
			{t("share.viewOnly")}
		</p>
	);
}

/** The chat waits for a dialog this connection may not answer: the owner's approval of a guest's command. */
export function AwaitingOtherLine() {
	const t = useT();
	return (
		<p
			data-testid="chat-awaiting-owner"
			role="status"
			className="mx-12 mb-4 flex shrink-0 items-center gap-8 text-text-muted tr-text-metadata"
		>
			<RiShieldUserLine aria-hidden className="size-14 shrink-0" />
			{t("share.awaitingOwner")}
		</p>
	);
}
