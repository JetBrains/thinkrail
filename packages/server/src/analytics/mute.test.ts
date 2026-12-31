import { expect, test } from "bun:test";
import { environmentMute } from "./mute";

test("CI and bun test silence both tiers", () => {
	expect(environmentMute({ CI: "true" })).toBe("ci");
	expect(environmentMute({ CI: "" })).toBeNull();
	expect(environmentMute({ NODE_ENV: "test" })).toBe("test");
	expect(environmentMute({ NODE_ENV: "production" })).toBeNull();
	expect(environmentMute({ THINKRAIL_NO_ANALYTICS: "1", CI: "1", NODE_ENV: "test" })).toBe("ci");
});
