interface TurnShape {
	kind: string;
	label?: string | undefined;
}

export function isNoticeTurn(turn: TurnShape): boolean {
	return turn.kind === "system" && turn.label !== undefined;
}

export function lastNonNoticeTurn<T extends TurnShape>(turns: readonly T[]): T | undefined {
	return turns.findLast((turn) => !isNoticeTurn(turn));
}
