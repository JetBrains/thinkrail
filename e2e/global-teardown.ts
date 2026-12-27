import { removeTree } from "@thinkrail/shared/removeTree";
import { E2E_BINARY_CACHE, E2E_DESKTOP_CACHE, E2E_LANE_DIR } from "./fixtures/paths";

export default function globalTeardown(): void {
	removeTree(E2E_LANE_DIR);
	removeTree(E2E_BINARY_CACHE);
	removeTree(E2E_DESKTOP_CACHE);
}
