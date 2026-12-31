import { RiStopFill, RiTeamLine } from "@remixicon/react";
import type { PeerResourceSummary, PeerState } from "@thinkrail/contracts";
import { type Translator, useT } from "@thinkrail/locales/react";
import { IconButton } from "@thinkrail/ui/button";
import { ListStateIcon } from "./resourceRow";

function stateWord(t: Translator, state: PeerState): string {
	switch (state) {
		case "working":
			return t("resources.peers.state.working");
		case "needs-you":
			return t("resources.peers.state.needsYou");
		case "idle":
			return t("resources.peers.state.idle");
	}
}

function PeerRow({
	peer,
	authoritative,
	onOpen,
	onStop,
}: {
	peer: PeerResourceSummary;
	authoritative: boolean;
	onOpen: (sessionId: string) => void;
	onStop: (sessionId: string) => void;
}) {
	const t = useT();
	const word = stateWord(t, peer.state);
	const title = peer.title || t("resources.peers.untitled");
	const report = peer.lastReport?.text.trim().split("\n")[0];
	return (
		<li
			data-testid="resources-peer-row"
			data-session-id={peer.sessionId}
			data-state={peer.state}
			className="group/peer flex min-h-panel-row items-center gap-8 rounded-sm px-4 hover:bg-control-bg-hovered"
		>
			<button
				type="button"
				tabIndex={0}
				data-testid="resources-peer-open"
				aria-label={t("resources.peers.rowLabel", { role: peer.roleName, title, state: word })}
				onClick={() => onOpen(peer.sessionId)}
				className="flex min-w-0 flex-1 items-center gap-8 rounded-sm text-left tr-text-ui focus-visible:focus-ring"
			>
				{peer.state === "idle" ? (
					<span aria-hidden className="size-14 shrink-0" />
				) : (
					<ListStateIcon state={peer.state} row />
				)}
				<span className="shrink-0 text-text-default">{peer.roleName}</span>
				<span className="min-w-0 truncate text-text-muted">{title}</span>
				<span
					className={
						peer.state === "needs-you"
							? "shrink-0 text-feedback-warning tr-text-metadata"
							: "shrink-0 text-text-subtle tr-text-metadata"
					}
				>
					{word}
				</span>
				{report ? (
					<span
						data-testid="resources-peer-report"
						title={peer.lastReport?.text}
						className="min-w-0 flex-1 truncate text-text-subtle tr-text-metadata"
					>
						{t("resources.peers.lastReport", { text: report })}
					</span>
				) : null}
			</button>
			{peer.state !== "idle" ? (
				<IconButton
					variant="ghost"
					size="s"
					icon={RiStopFill}
					tabIndex={0}
					data-testid="resources-peer-stop"
					wrapTrigger
					label={t("resources.peers.stop", { title })}
					disabled={!authoritative}
					onClick={() => onStop(peer.sessionId)}
					className="opacity-0 focus-visible:opacity-100 group-hover/peer:opacity-100"
				/>
			) : null}
		</li>
	);
}

export function PeersSection({
	peers,
	authoritative,
	onOpen,
	onStop,
}: {
	peers: readonly PeerResourceSummary[];
	authoritative: boolean;
	onOpen: (sessionId: string) => void;
	onStop: (sessionId: string) => void;
}) {
	const t = useT();
	if (peers.length === 0) return null;
	const working = peers.filter((peer) => peer.state !== "idle").length;
	return (
		<section
			data-testid="resources-peers"
			aria-label={t("resources.peers.section")}
			className="mt-panel-section border-border-muted border-t pt-panel-section"
		>
			<h3 className="flex h-panel-row items-center gap-8 px-8 text-text-muted tr-text-metadata">
				<RiTeamLine className="size-14 shrink-0" aria-hidden />
				<span className="tr-text-emphasis text-text-default">{t("resources.peers.section")}</span>
				<span>
					{working > 0
						? t("resources.peers.meta", { count: peers.length, working })
						: t("resources.peers.count", { count: peers.length })}
				</span>
			</h3>
			<ul className="flex flex-col">
				{peers.map((peer) => (
					<PeerRow
						key={peer.sessionId}
						peer={peer}
						authoritative={authoritative}
						onOpen={onOpen}
						onStop={onStop}
					/>
				))}
			</ul>
		</section>
	);
}
