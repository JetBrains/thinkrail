import type { MessageKey } from "@thinkrail/locales";
import type { ConnectionStatus } from "../transport";

export const CONNECTION_STATUS_LABEL = {
	connected: "shell.connection.connected",
	connecting: "shell.connection.connecting",
	disconnected: "shell.connection.disconnected",
} satisfies Record<ConnectionStatus, MessageKey>;

export const CONNECTION_STATUS_DOT: Record<ConnectionStatus, string> = {
	connected: "text-feedback-success",
	connecting: "text-feedback-warning",
	disconnected: "text-feedback-error",
};
