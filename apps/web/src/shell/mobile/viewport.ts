import { useMediaQuery } from "../../lib";

/** A phone-class touch screen: narrow either way round, or an installed app on a touch device. */
export const MOBILE_SHELL_QUERY = [
	"(pointer: coarse) and (max-width: 767px)",
	"(pointer: coarse) and (max-height: 499px)",
	"(pointer: coarse) and (display-mode: standalone)",
].join(", ");

export function useMobileShell(): boolean {
	return useMediaQuery(MOBILE_SHELL_QUERY);
}
