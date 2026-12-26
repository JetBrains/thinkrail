import type {
	NativeUpdaterDependency,
	NativeUpdaterInfo,
	NativeUpdaterStatusEntry,
} from "./controller";

export async function settle(): Promise<void> {
	for (let index = 0; index < 12; index += 1) await Promise.resolve();
}

export class FakeUpdater implements NativeUpdaterDependency {
	info: NativeUpdaterInfo;
	checkCalls = 0;
	downloadCalls = 0;
	checkResult: Promise<NativeUpdaterInfo> | undefined;
	downloadResult: Promise<void> | undefined;
	listener: ((entry: NativeUpdaterStatusEntry) => void) | null = null;

	constructor(updateReady = false) {
		this.info = { version: "1.1.0", updateAvailable: true, updateReady, error: "" };
	}

	updateInfo(): NativeUpdaterInfo {
		return this.info;
	}

	onStatusChange(listener: ((entry: NativeUpdaterStatusEntry) => void) | null): void {
		this.listener = listener;
	}

	async checkForUpdate(): Promise<NativeUpdaterInfo> {
		this.checkCalls += 1;
		return this.checkResult ? this.checkResult : this.info;
	}

	async downloadUpdate(): Promise<void> {
		this.downloadCalls += 1;
		if (this.downloadResult) await this.downloadResult;
	}

	emit(entry: NativeUpdaterStatusEntry): void {
		this.listener?.(entry);
	}
}
