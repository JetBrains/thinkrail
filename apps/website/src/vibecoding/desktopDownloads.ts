import type { CpuArchitecture } from "../installPlatform";
import { LATEST_DOWNLOAD_URL } from "../repository";

export type InstallPlatform = "macos" | "windows" | "linux";

type DesktopDownload = {
	architecture: string;
	label: string;
	href: string;
};

type InstallPlatformOption = {
	id: InstallPlatform;
	label: string;
	desktop: {
		detail: string;
		downloads: ReadonlyArray<DesktopDownload>;
	};
};

const installPlatformOptions = {
	macos: {
		id: "macos",
		label: "macOS",
		desktop: {
			detail: "Apple Silicon / Intel",
			downloads: [
				{
					architecture: "Apple Silicon",
					label: "Apple Silicon .dmg",
					href: `${LATEST_DOWNLOAD_URL}/thinkrail-desktop-darwin-arm64.dmg`,
				},
				{
					architecture: "Intel",
					label: "Intel .dmg",
					href: `${LATEST_DOWNLOAD_URL}/thinkrail-desktop-darwin-x64.dmg`,
				},
			],
		},
	},
	windows: {
		id: "windows",
		label: "Windows",
		desktop: {
			detail: "Windows x64",
			downloads: [
				{
					architecture: "x64",
					label: "Download .zip",
					href: `${LATEST_DOWNLOAD_URL}/thinkrail-desktop-windows-x64.zip`,
				},
			],
		},
	},
	linux: {
		id: "linux",
		label: "Linux",
		desktop: {
			detail: "Ubuntu 24.04+ · run ./installer",
			downloads: [
				{
					architecture: "x64",
					label: "x64 .tar.gz",
					href: `${LATEST_DOWNLOAD_URL}/thinkrail-desktop-linux-x64.tar.gz`,
				},
				{
					architecture: "ARM64",
					label: "ARM64 .tar.gz",
					href: `${LATEST_DOWNLOAD_URL}/thinkrail-desktop-linux-arm64.tar.gz`,
				},
			],
		},
	},
} as const satisfies Record<InstallPlatform, InstallPlatformOption>;

export const installPlatforms = [
	installPlatformOptions.macos,
	installPlatformOptions.windows,
	installPlatformOptions.linux,
] as const satisfies ReadonlyArray<InstallPlatformOption>;

export function getInstallPlatform(platform: InstallPlatform): InstallPlatformOption {
	return installPlatformOptions[platform];
}

export function directDesktopDownload(
	platform: InstallPlatform,
	architecture?: CpuArchitecture,
): DesktopDownload | undefined {
	const downloads = getInstallPlatform(platform).desktop.downloads;
	if (platform === "macos") {
		const preferred = architecture === "x64" ? "Intel" : "Apple Silicon";
		return downloads.find((download) => download.architecture === preferred);
	}
	return downloads.length === 1 ? downloads[0] : undefined;
}

type PlatformNavigator = {
	platform: string;
	userAgent?: string;
	maxTouchPoints: number;
	userAgentData?: { platform?: string };
};

export function detectInstallPlatform(nav: PlatformNavigator): InstallPlatform | undefined {
	const platform = (nav.userAgentData?.platform || nav.platform || "").toLowerCase();
	const combined = `${platform} ${nav.userAgent ?? ""}`.toLowerCase();
	if (/android|iphone|ipad|ipod|cros/.test(combined)) return undefined;
	if (nav.maxTouchPoints > 1 && /mac/.test(platform)) return undefined;
	if (/win/.test(platform) || /windows/.test(combined)) return "windows";
	if (/mac/.test(platform)) return "macos";
	if (/linux|x11/.test(platform)) return "linux";
	return undefined;
}
