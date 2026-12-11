import type { RewindPoint } from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@thinkrail/ui/dialog";
import { useEffect, useState } from "react";

export type RewindTarget = Pick<RewindPoint, "timestamp" | "preview">;

export function RewindDialog({
	target,
	load,
	onRewind,
	onClose,
}: {
	target: RewindTarget | null;
	load: () => Promise<RewindPoint[]>;
	onRewind: (entryId: string) => Promise<void>;
	onClose: () => void;
}) {
	const t = useT();
	const [points, setPoints] = useState<(RewindPoint & { number: number })[] | null>(null);
	const [selection, setSelection] = useState<string | null>(null);
	const [loadError, setLoadError] = useState(false);
	const [pending, setPending] = useState(false);
	const [rewindError, setRewindError] = useState(false);
	useEffect(() => {
		let cancelled = false;
		void load().then(
			(result) => {
				if (cancelled) return;
				setPoints(result.map((point, index) => ({ ...point, number: index + 1 })).toReversed());
				if (!target) return;
				const matches = result.filter(
					(point) => point.timestamp === target.timestamp && point.preview === target.preview,
				);
				if (matches.length === 1) setSelection(matches[0]?.entryId ?? null);
			},
			() => {
				if (!cancelled) setLoadError(true);
			},
		);
		return () => {
			cancelled = true;
		};
	}, [load, target]);

	const confirm = async () => {
		if (!selection || pending) return;
		setPending(true);
		setRewindError(false);
		try {
			await onRewind(selection);
			onClose();
		} catch {
			setPending(false);
			setRewindError(true);
		}
	};

	return (
		<Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>{t("chat.rewind.title")}</DialogTitle>
					<DialogDescription>{t("chat.rewind.description")}</DialogDescription>
				</DialogHeader>
				{loadError ? (
					<p role="alert">{t("chat.rewind.loadFailed")}</p>
				) : points === null ? (
					<p role="status">{t("chat.rewind.loading")}</p>
				) : points.length === 0 ? (
					<p>{t("chat.rewind.empty")}</p>
				) : (
					<div className="flex max-h-[40vh] flex-col gap-4 overflow-y-auto">
						{points.map((point) => (
							<Button
								key={point.entryId}
								variant={selection === point.entryId ? "soft-primary" : "ghost"}
								aria-pressed={selection === point.entryId}
								className="shrink-0"
								disabled={pending}
								onClick={() => setSelection(point.entryId)}
							>
								<span className="shrink-0 text-text-subtle">
									{t("chat.rewind.promptNumber", { number: point.number })}
								</span>
								<span className="w-full truncate text-left">{point.preview}</span>
							</Button>
						))}
					</div>
				)}
				{rewindError ? <p role="alert">{t("chat.rewind.failed")}</p> : null}
				<DialogFooter>
					<Button variant="ghost" onClick={onClose} disabled={pending}>
						{t("common.cancel")}
					</Button>
					<Button onClick={() => void confirm()} disabled={!selection || pending}>
						{t("chat.rewind.confirm")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
