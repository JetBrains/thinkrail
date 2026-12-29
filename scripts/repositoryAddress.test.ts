import { expect, test } from "bun:test";
import { join } from "node:path";
import { REPO_SLUG } from "../packages/contracts/src/repository";

const root = join(import.meta.dir, "..");

const copies = [
	["apps/website/src/repository.ts", `const REPO_SLUG = "${REPO_SLUG}"`],
	[
		"apps/cli/src/update.ts",
		`const GITHUB_RELEASES_URL = "https://github.com/${REPO_SLUG}/releases"`,
	],
	["install.sh", `REPO="\${THINKRAIL_REPO:-${REPO_SLUG}}"`],
	["install.ps1", `else { '${REPO_SLUG}' }`],
	[".github/scripts/release.ts", `const repo = "${REPO_SLUG}"`],
	[".github/workflows/_release.yml", `github.repository == '${REPO_SLUG}'`],
	[".github/workflows/nightly.yml", `github.repository == '${REPO_SLUG}'`],
	[".github/workflows/stable.yml", `github.repository == '${REPO_SLUG}'`],
] as const;

test.each(copies)("%s names the same repository as contracts", async (path, expected) => {
	expect(await Bun.file(join(root, path)).text()).toContain(expected);
});
