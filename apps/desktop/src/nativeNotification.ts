import type { NativeNotificationInput } from "@thinkrail/contracts";
import type { NotificationOptions } from "electrobun/main";

export function nativeNotificationOptions(input: NativeNotificationInput) {
	return {
		title: input.title,
		body: input.body,
		...(input.subtitle === undefined ? {} : { subtitle: input.subtitle }),
		...(input.silent === undefined ? {} : { silent: input.silent }),
		showWhenFocused: false,
	} satisfies NotificationOptions;
}
