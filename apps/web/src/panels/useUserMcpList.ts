import type { McpListResult } from "@thinkrail/contracts";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type McpWorkspaceProjection, useAppStore } from "@/store";
import { errorText, requestUserMcpList } from "@/transport";

export interface UserMcpList {
	/** The read the projection answers: connection, welcome, Retry and the pi packages state. */
	key: string;
	/** Absent while loading, after a failed read and while a `refresh` is reading: an unconfirmed list is never shown. */
	projection: McpWorkspaceProjection | undefined;
	readFailure: string | null;
	retry: () => void;
	refresh: () => void;
	write: (work: () => Promise<McpListResult>) => Promise<McpListResult>;
}

export function userMcpProjection(result: McpListResult): McpWorkspaceProjection {
	return {
		servers: result.servers,
		configErrors: result.configErrors ?? [],
		handledElsewhere: result.handledElsewhere ?? null,
		sessions: {},
	};
}

interface Held {
	/** The read it answers; a list read before a newer key (a pi package or built-in change, a refresh) is not shown. */
	key: string;
	result: McpListResult;
}

export function useUserMcpList(): UserMcpList {
	const connected = useAppStore((s) => s.status === "connected");
	const generation = useAppStore((s) => s.connectionGeneration);
	const welcome = useAppStore((s) => s.welcomeGeneration);
	const packagesVersion = useAppStore((s) => s.packagesVersion);
	const [held, setHeld] = useState<Held | null>(null);
	const [readFailure, setReadFailure] = useState<string | null>(null);
	const [attempt, setAttempt] = useState(0);
	const key = `${generation}:${welcome}:${attempt}:${packagesVersion}`;
	const currentKey = useRef(key);
	useLayoutEffect(() => {
		currentKey.current = key;
	}, [key]);

	useEffect(() => {
		if (!connected) return;
		let current = true;
		requestUserMcpList("mcp.list", {}, { fresh: true }).then(
			(result) => {
				if (!current) return;
				setHeld({ key, result });
				setReadFailure(null);
			},
			(error: unknown) => {
				if (current) setReadFailure(errorText(error));
			},
		);
		return () => {
			current = false;
		};
	}, [connected, key]);

	const projection = useMemo(
		() =>
			held && held.key === key && readFailure === null ? userMcpProjection(held.result) : undefined,
		[held, key, readFailure],
	);
	const refresh = () => setAttempt((value) => value + 1);

	return {
		key,
		projection,
		readFailure,
		retry: refresh,
		refresh,
		write: (work) => {
			const startedFor = currentKey.current;
			return work().then(
				(result) => {
					if (startedFor === currentKey.current) {
						setHeld({ key: startedFor, result });
						setReadFailure(null);
					} else refresh();
					return result;
				},
				(error: unknown) => {
					refresh();
					throw error;
				},
			);
		},
	};
}
