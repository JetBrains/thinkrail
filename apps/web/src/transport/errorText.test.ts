import { afterEach, expect, test } from "bun:test";
import { applyLocale } from "@thinkrail/locales/react";
import { errorText } from "./errorText";
import { RequestError } from "./requestError";

afterEach(() => applyLocale("en", {}));

test("a known host reason is worded in the interface language with its parameters", async () => {
	const notGit = new RequestError("NOT_GIT", "Not a git repository: /srv/plain", {
		reason: "not-repository",
		params: { path: "/srv/plain" },
	});
	const urlInvalid = new RequestError(
		"PROJECT_CLONE_INVALID",
		"Enter a valid Git repository URL.",
		{
			reason: "url-invalid",
		},
	);
	expect(errorText(notGit)).toBe("Not a git repository: /srv/plain");
	await applyLocale("ru", {});
	expect(errorText(notGit)).toBe("Это не Git-репозиторий: /srv/plain");
	expect(errorText(urlInvalid)).toBe("Укажите корректный URL Git-репозитория.");
});

test.each(["zh-CN", "zh-TW"])("review snapshot limits are localized in %s", async (locale) => {
	await applyLocale(locale, {});
	const message = errorText(
		new RequestError("RESOURCE_UNAVAILABLE", "fallback", {
			reason: "review-snapshot",
			params: { paths: 512, mib: 32 },
		}),
	);
	expect(message).toContain(locale === "zh-CN" ? "评审快照" : "審查快照");
	expect(message).toContain("512");
	expect(message).toContain("32 MiB");
	expect(
		errorText(new RequestError("RESOURCE_UNAVAILABLE", "fallback", { reason: "review-unstable" })),
	).toContain(locale === "zh-CN" ? "停止变化" : "停止變動");
});

test("a reason the table does not hold for that code keeps the host's message", async () => {
	await applyLocale("ru", {});
	for (const [code, reason] of [
		["NOT_GIT", "future-reason"],
		["NOT_GIT", "constructor"],
		["ALREADY_OPEN", "not-repository"],
	] as const) {
		expect(errorText(new RequestError(code, "The host's own words", { reason }))).toBe(
			"The host's own words",
		);
	}
});

test("a coded error without a detail keeps the host's message", async () => {
	await applyLocale("ru", {});
	expect(errorText(new RequestError("NOT_GIT", "Not a git repository: /srv/old"))).toBe(
		"Not a git repository: /srv/old",
	);
});

test("an uncoded error keeps its message, and nothing at all gives the fallback", async () => {
	await applyLocale("ru", {});
	expect(errorText(new Error("Git clone failed: fatal: unable to access"))).toBe(
		"Git clone failed: fatal: unable to access",
	);
	expect(errorText(undefined, "Could not clone")).toBe("Could not clone");
});
