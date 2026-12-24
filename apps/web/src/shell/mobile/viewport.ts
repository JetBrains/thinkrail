import { useMediaQuery } from "../../lib";

/** A phone-class touch screen: narrow either way round, or an installed app on a touch device. */
export const MOBILE_SHELL_QUERY = [
	"(pointer: coarse) and (max-width: 767px)",
	"(pointer: coarse) and (max-height: 499px)",
	"(pointer: coarse) and (display-mode: standalone)",
].join(", ");

export const KEYBOARD_UP_HIDDEN =
	"[@media(max-height:600px)]:group-has-[textarea:focus]/phone:hidden [@media(max-height:600px)]:group-has-[input:focus]/phone:hidden";

export function useMobileShell(): boolean {
	return useMediaQuery(MOBILE_SHELL_QUERY);
}
