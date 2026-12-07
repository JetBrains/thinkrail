import type { NativeNotificationInput } from "@thinkrail/contracts";

export function nativeNotificationOptions(input: NativeNotificationInput) {
	return {
		title: input.title,
		body: input.body,
		...(input.subtitle === undefined ? {} : { subtitle: input.subtitle }),
		...(input.silent === undefined ? {} : { silent: input.silent }),
		showWhenFocused: false,
	};
}
