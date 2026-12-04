import { expect, test } from "bun:test";
import {
	FS_OPEN_EXTERNALLY_PROTOCOL_VERSION,
	FS_REVEAL_PROTOCOL_VERSION,
} from "@thinkrail/contracts";
import { supportsFsOpenExternally, supportsFsReveal } from "./fileTreeActions";
import { revealInFileManagerLabel } from "./RevealMenuItems";

test("the OS reveal is named after the host's file manager", () => {
	expect(revealInFileManagerLabel("darwin")).toBe("panels.reveal.finder");
	expect(revealInFileManagerLabel("win32")).toBe("panels.reveal.explorer");
	expect(revealInFileManagerLabel("linux")).toBe("panels.reveal.fileManager");
	expect(revealInFileManagerLabel(null)).toBe("panels.reveal.fileManager");
});

test("the OS reveal is offered only by a host that answers fs.reveal", () => {
	expect(supportsFsReveal(null)).toBe(false);
	expect(supportsFsReveal(FS_REVEAL_PROTOCOL_VERSION - 1)).toBe(false);
	expect(supportsFsReveal(FS_REVEAL_PROTOCOL_VERSION)).toBe(true);
});

test("opening with the default application is offered only by a host that answers fs.openExternally", () => {
	expect(supportsFsOpenExternally(null)).toBe(false);
	expect(supportsFsOpenExternally(FS_OPEN_EXTERNALLY_PROTOCOL_VERSION - 1)).toBe(false);
	expect(supportsFsOpenExternally(FS_OPEN_EXTERNALLY_PROTOCOL_VERSION)).toBe(true);
});
