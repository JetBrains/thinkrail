import type {
	ShellAddResult,
	ShellLinkInput,
	ShellSshOptions,
	ShellState,
} from "@thinkrail/contracts";
import type { WindowChromeGeometry } from "./windowChrome";

/** The trusted shell window's RPC: the host list and its actions; native bridges live in the surfaces. */
export type ShellRpc = {
	bun: {
		requests: {
			shellState: { params: undefined; response: ShellState };
			selectHost: { params: { hostId: string }; response: undefined };
			addHostByLink: { params: ShellLinkInput; response: ShellAddResult };
			sshHosts: { params: undefined; response: string[] };
			addHostBySsh: { params: { alias: string } & ShellSshOptions; response: ShellAddResult };
			cancelAddHost: { params: undefined; response: undefined };
			updateHost: { params: { hostId: string }; response: undefined };
			removeHost: { params: { hostId: string }; response: undefined };
			surfacePreload: { params: { hostId: string }; response: string | null };
		};
		messages: { surfaceShown: { hostId: string | null } };
	};
	webview: {
		requests: Record<string, never>;
		messages: {
			shellStateChanged: ShellState;
			windowChromeChanged: WindowChromeGeometry;
		};
	};
};
