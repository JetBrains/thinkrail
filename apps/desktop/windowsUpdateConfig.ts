export const FORK_UPDATE_REPOSITORY = "caozisheng/oh-my-thinkrail";
export const FORK_UPDATE_BASE_URL = `https://github.com/${FORK_UPDATE_REPOSITORY}/releases/latest/download`;

export function windowsQualificationFeed(
	platform: string,
	qualification: string | undefined,
): string {
	return platform === "win32" && qualification === "1" ? FORK_UPDATE_BASE_URL : "";
}
