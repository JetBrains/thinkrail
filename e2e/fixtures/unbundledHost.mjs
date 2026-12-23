// Boots the ordinary dev host with no built-in extension composed or reserved.
import {
	builtinServerExtensions,
	WEB_ONLY_BUILTIN_EXTENSION_NAMES,
} from "../../packages/server/src/extensions/registry";

builtinServerExtensions.splice(0);
WEB_ONLY_BUILTIN_EXTENSION_NAMES.splice(0);
await import("../../packages/server/src/dev");
