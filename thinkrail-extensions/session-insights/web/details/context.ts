import { createContext, useContext } from "react";
import type { DetailTab } from "./tabs";

/** What the call details of one session view share: the last picked tab. */
export interface DetailsHost {
	tab: DetailTab | null;
	onTab: (tab: DetailTab) => void;
}

export const DetailsContext = createContext<DetailsHost | null>(null);

export function useDetailsHost(): DetailsHost | null {
	return useContext(DetailsContext);
}
