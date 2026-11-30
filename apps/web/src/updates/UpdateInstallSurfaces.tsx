import type { NativeUpdateInstallResult } from "@thinkrail/contracts";
import { t as translateNow, useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@thinkrail/ui/dialog";
import { useEffect, useRef, useState } from "react";
import { useAppStore } from "../store";
import { InstallDialog } from "./InstallDialog";
import { InstallDetailsDialog, InstallFailedDialog } from "./InstallResultDialogs";
import { installRecovery } from "./installCopy";
import type { UpdatesController } from "./useUpdates";

function resultKey(result: NativeUpdateInstallResult): string {
	return [result.outcome, result.fromVersion, result.toVersion, result.log.at(-1)?.at].join("|");
}

export function UpdateInstallSurfaces({ updates }: { updates: UpdatesController | null }) {
	const t = useT();
	const native = updates?.source === "native" ? updates : null;
	const [details, setDetails] = useState<NativeUpdateInstallResult | null>(null);
	const announced = useRef<string | null>(null);
	const lastInstall = native?.state.lastInstall ?? null;
	const installed = lastInstall?.outcome === "installed" ? lastInstall : null;
	const dismiss = native?.dismissInstallResult;

	useEffect(() => {
		if (!installed || !dismiss) return;
		const key = resultKey(installed);
		if (announced.current === key) return;
		announced.current = key;
		useAppStore.getState().pushToast({
			variant: "success",
			title: translateNow("updates.result.toast.title", { version: installed.toVersion }),
			message: installed.fromVersion
				? translateNow("updates.result.toast.from", { version: installed.fromVersion })
				: translateNow("updates.result.toast.fromUnknown"),
			action: {
				label: translateNow("updates.result.toast.details"),
				onClick: () => setDetails(installed),
			},
		});
		dismiss();
	}, [installed, dismiss]);

	if (!native) return null;
	const failed =
		!native.restartConfirmation && lastInstall && lastInstall.outcome !== "installed"
			? lastInstall
			: null;
	return (
		<>
			{native.restartConfirmation ? (
				<Dialog
					open
					onOpenChange={(open) => {
						if (!open) native.restartConfirmation?.cancel();
					}}
				>
					<DialogContent data-testid="update-restart-confirmation">
						<DialogHeader>
							<DialogTitle>{t("updates.confirm.title")}</DialogTitle>
							<DialogDescription>{t("updates.confirm.interruptions")}</DialogDescription>
						</DialogHeader>
						<DialogFooter>
							<Button variant="outline" onClick={native.restartConfirmation.cancel}>
								{t("common.cancel")}
							</Button>
							<Button onClick={native.restartConfirmation.confirm}>
								{t("updates.action.installRestart")}
							</Button>
						</DialogFooter>
					</DialogContent>
				</Dialog>
			) : null}
			<InstallDialog state={native.state} />
			{failed ? (
				<InstallFailedDialog
					result={failed}
					currentVersion={native.state.version}
					recovery={installRecovery(t, native.state)}
					onRecover={(kind) => {
						if (kind === "install") native.restartToUpdate();
						else if (kind === "download") native.downloadUpdate();
						else native.checkForUpdates();
					}}
					onLater={native.dismissInstallResult}
				/>
			) : null}
			{details ? <InstallDetailsDialog result={details} onClose={() => setDetails(null)} /> : null}
		</>
	);
}
