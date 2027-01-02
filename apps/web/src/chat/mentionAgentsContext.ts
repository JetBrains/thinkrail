import type { MentionAgent } from "@thinkrail/contracts";
import { createContext } from "react";

/** The chat's taggable agents; `null` until the first catalog read answers. */
export const MentionAgentsContext = createContext<readonly MentionAgent[] | null>(null);
