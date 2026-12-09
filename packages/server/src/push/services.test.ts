import { describe, expect, test } from "bun:test";
import { isKnownPushService } from "./services";

describe("isKnownPushService", () => {
	test("accepts the browser vendors' push services", () => {
		for (const endpoint of [
			"https://web.push.apple.com/QGm3n0t-token",
			"https://fcm.googleapis.com/fcm/send/abc:def",
			"https://fcm.googleapis.com:443/wp/abc",
			"https://updates.push.services.mozilla.com/wpush/v2/gAAAA",
			"https://wns2-par02p.notify.windows.com/w/?token=BQYAAA",
			"https://DB5.notify.windows.com/w/?token=x",
		]) {
			expect([endpoint, isKnownPushService(endpoint)]).toEqual([endpoint, true]);
		}
	});

	test("refuses every other target a paired device could aim the host's POST at", () => {
		for (const endpoint of [
			"http://fcm.googleapis.com/fcm/send/abc",
			"https://fcm.googleapis.com:8443/fcm/send/abc",
			"https://user:pass@fcm.googleapis.com/fcm/send/abc",
			"https://fcm.googleapis.com./fcm/send/abc",
			"https://fcm.googleapis.com.evil.example/fcm",
			"https://evilfcm.googleapis.com/fcm",
			"https://notify.windows.com/w/",
			"https://evilnotify.windows.com/w/",
			"https://notify.windows.com.evil.example/w/",
			"https://127.0.0.1/push",
			"https://localhost/push",
			"https://[::1]/push",
			"https://push.example.test/abc",
			"not a url",
		]) {
			expect([endpoint, isKnownPushService(endpoint)]).toEqual([endpoint, false]);
		}
	});
});
