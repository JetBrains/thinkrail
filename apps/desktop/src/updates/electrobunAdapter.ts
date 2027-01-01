import { dlopen, FFIType, suffix } from "bun:ffi";
import { dirname, join } from "node:path";
import { Updater, Utils } from "electrobun/main";
import { desktopError } from "../errorReporting";
import type { DesktopDialogLabels } from "../nativeLabels";
import {
	createNativeUpdateController,
	type NativeUpdateController,
	type NativeUpdaterDependency,
} from "./controller";
import { hasDesktopArtifactTestSeam, nativeUpdatesEnabled } from "./enablement";
import {
	createUpdateJournalStore,
	UPDATE_JOURNAL_FILE,
	type UpdateJournalStore,
	unreconciledInstallResult,
} from "./journal";
import { createDesktopQuitCoordinator, type DesktopQuitCoordinator } from "./quitCoordinator";

export interface ElectrobunUpdateControllerOptions {
	isPackaged: boolean;
	version: string;
	channel: string;
	platform: NodeJS.Platform;
	arch: string;
	userData: string;
	allowUpdates?: boolean;
	restartToUpdate(): Promise<boolean>;
}

function updateJournal(userData: string) {
	return createUpdateJournalStore(join(userData, UPDATE_JOURNAL_FILE), (error) => {
		desktopError("updates", "update journal failed", error);
	});
}

export function readPendingInstallVersion(userData: string): string | null {
	const journal = updateJournal(userData).read();
	return journal?.state === "pending" ? journal.toVersion : null;
}

const electrobunUpdater: NativeUpdaterDependency = {
	updateInfo: () => Updater.updateInfo(),
	onStatusChange: (listener) => {
		Updater.onStatusChange(listener ? (entry) => listener(entry) : null);
	},
	checkForUpdate: () => Updater.checkForUpdate(),
	downloadUpdate: () => Updater.downloadUpdate(),
};

export function createElectrobunQuitCoordinator(
	shutdown: () => Promise<void>,
	dialogLabels: () => DesktopDialogLabels,
): DesktopQuitCoordinator {
	return createDesktopQuitCoordinator({
		shutdown,
		quit: () => {
			Utils.quit();
		},
		applyUpdate: () => Updater.applyUpdate(),
		getUpdateError: () => Updater.updateInfo().error,
		reportUpdateFailure: async (message) => {
			const labels = dialogLabels();
			await Utils.showMessageBox({
				type: "error",
				title: labels["desktop.dialog.updateRestartFailedTitle"],
				message: labels["desktop.dialog.updateRestartFailed"],
				detail: message,
				buttons: [labels["desktop.dialog.quit"]],
			});
		},
		reportLifecycleError: (error) => {
			desktopError("updates", "update lifecycle failed", error);
		},
	});
}

function coreLastError(): string | null {
	try {
		const library =
			process.platform === "win32" ? "ElectrobunCore.dll" : `libElectrobunCore.${suffix}`;
		const core = dlopen(join(dirname(process.execPath), library), {
			electrobun_core_last_error: { args: [], returns: FFIType.cstring },
		});
		return core.symbols.electrobun_core_last_error()?.toString() || null;
	} catch {
		return null;
	}
}

async function readLocalUpdateInfo() {
	try {
		return await Updater.getLocalInfo();
	} catch (error) {
		const detail = coreLastError();
		desktopError(
			"updates",
			`update metadata is unavailable, so updates are off for this run${detail ? ` (${detail})` : ""}`,
			error,
		);
		return null;
	}
}

function settleInstallWithoutUpdater(journal: UpdateJournalStore, version: string): void {
	const saved = journal.read();
	if (saved?.state !== "pending") return;
	journal.write({
		schemaVersion: 1,
		state: "resolved",
		result: unreconciledInstallResult(saved, version),
	});
}

export async function createElectrobunUpdateController(
	options: ElectrobunUpdateControllerOptions,
): Promise<NativeUpdateController> {
	const local = await readLocalUpdateInfo();
	const journal = updateJournal(options.userData);
	if (local === null) settleInstallWithoutUpdater(journal, options.version);
	const enabled =
		options.allowUpdates !== false &&
		local !== null &&
		nativeUpdatesEnabled({
			isPackaged: options.isPackaged,
			channel: local.channel,
			baseUrl: local.baseUrl,
			platform: options.platform,
			arch: options.arch,
			artifactTestSeam: hasDesktopArtifactTestSeam(process.env),
		});
	return createNativeUpdateController({
		enabled,
		version: local?.version || options.version,
		channel: local?.channel || options.channel,
		updater: electrobunUpdater,
		restartToUpdate: options.restartToUpdate,
		journal,
	});
}
