import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
	createWorkspaceViaDialog,
	openAppFresh,
	openFixtureProject,
	openWorkspaceChat,
	revealWorkbenchTool,
	visibleTerminalScreen,
	waitTerminalReady,
} from "./fixtures/app";
import { pierreLines } from "./fixtures/pierre";
import { BRAND_FACE, CODE_FACE, INTERFACE_FACE } from "./fixtures/typography";

type TypeInfo = {
	family: string;
	size: string;
	weight: string;
	lineHeight: string;
	spacing: string;
	transform: string;
};

async function typeOf(locator: import("@playwright/test").Locator): Promise<TypeInfo> {
	await expect(locator).toBeVisible();
	return locator.evaluate((el) => {
		const s = getComputedStyle(el);
		return {
			family: s.fontFamily,
			size: s.fontSize,
			weight: s.fontWeight,
			lineHeight: s.lineHeight,
			spacing: s.letterSpacing,
			transform: s.textTransform,
		};
	});
}

test("welcome hero renders the generated brand style", async ({ page }) => {
	await openAppFresh(page);
	await openFixtureProject(page);
	const welcomeTitle = await typeOf(page.getByTestId("welcome-title"));
	expect(welcomeTitle).toMatchObject({ size: "44px", weight: "400", lineHeight: "55px" });
	expect(welcomeTitle.family).toMatch(BRAND_FACE);
});

test("dialog title and card title share one typography", async ({ page }) => {
	await openFixtureProject(page);

	const card = await typeOf(page.locator(".tr-title-card").first());

	await page.getByTestId("open-settings").click();
	const dialog = await typeOf(
		page.getByTestId("settings-dialog").locator(".tr-title-dialog").first(),
	);
	expect(dialog).toMatchObject({ size: "14px", weight: "600", lineHeight: "17.5px" });

	expect(card.size).toBe(dialog.size);
	expect(card.weight).toBe(dialog.weight);
	expect(card.lineHeight).toBe(dialog.lineHeight);
	expect(card.family).toBe(dialog.family);
});

test("entity rows, branch metadata and eyebrows are proportional", async ({ page }) => {
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	for (const testid of ["project-item", "workspace-item", "workspace-name", "workspace-branch"]) {
		const type = await typeOf(page.getByTestId(testid).first());
		expect(type.family, `${testid} must be proportional`).toMatch(INTERFACE_FACE);
		expect(type.family, `${testid} must not be mono`).not.toMatch(CODE_FACE);
	}
	expect(await typeOf(page.locator(".tr-text-eyebrow").first())).toMatchObject({
		size: "12px",
		weight: "500",
		lineHeight: "16.8px",
		transform: "uppercase",
		spacing: "0.24px",
	});
});

test("Monaco and xterm render the generated code family and size", async ({ page }) => {
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await revealWorkbenchTool(page, "files");
	await page.getByTestId("file-node").filter({ hasText: "notes.txt" }).first().dblclick();
	const editor = page.locator(".monaco-editor .view-lines").first();
	await expect(editor).toBeVisible({ timeout: 30_000 });
	const editorType = await typeOf(editor);
	expect(editorType.family).toMatch(CODE_FACE);
	expect(editorType.size).toBe("12px");

	await waitTerminalReady(page);
	const termType = await typeOf(visibleTerminalScreen(page));
	expect(termType.family).toMatch(CODE_FACE);
	expect(termType.size).toBe("14px");
	const termLigatures = () =>
		visibleTerminalScreen(page).evaluate((el) => getComputedStyle(el).fontVariantLigatures);
	expect(await termLigatures()).toBe("none");
	await page.evaluate(() =>
		document.documentElement.style.setProperty("--tr-font-ligatures-code", "normal"),
	);
	try {
		expect(await termLigatures()).toBe("none");
	} finally {
		await page.evaluate(() =>
			document.documentElement.style.removeProperty("--tr-font-ligatures-code"),
		);
	}
});

test("Pierre diffs take the dense code size, the code row and the code ligatures token", async ({
	page,
}) => {
	await openFixtureProject(page);
	const workspace = await createWorkspaceViaDialog(page);
	writeFileSync(join(workspace.worktreePath, "notes.txt"), "a => b !== c\n");
	await revealWorkbenchTool(page, "changes");
	await page.getByTestId("change-item").filter({ hasText: "notes.txt" }).dblclick();
	const line = pierreLines(page.getByTestId("diff-view"), "!==").last();
	await expect(line).toBeVisible();
	const ligatures = () => line.evaluate((el) => getComputedStyle(el).fontVariantLigatures);

	const row = await typeOf(line);
	expect(row.family).toMatch(CODE_FACE);
	expect(row).toMatchObject({ size: "12px", lineHeight: "16px" });
	expect(await ligatures()).toBe("none");

	await page.evaluate(() =>
		document.documentElement.style.setProperty("--tr-font-ligatures-code", "normal"),
	);
	try {
		expect(await ligatures()).toBe("normal");
	} finally {
		await page.evaluate(() =>
			document.documentElement.style.removeProperty("--tr-font-ligatures-code"),
		);
	}
});

test("the chat and document markdown surfaces each wear their own prose system", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	await revealWorkbenchTool(page, "files");
	await page.getByTestId("file-node").filter({ hasText: "README.md" }).first().dblclick();
	await expect(page.getByTestId("markdown-preview")).toContainText("sample-project");

	const doc = page.locator(".tr-prose-doc").first();
	expect(await typeOf(doc)).toMatchObject({ size: "14px", weight: "370", lineHeight: "20.3px" });
	expect(await typeOf(doc.locator("h1").first())).toMatchObject({ size: "24px", weight: "600" });

	expect(await doc.evaluate((el) => el.classList.contains("tr-prose-chat"))).toBe(false);
	expect(await page.locator(".tr-prose-doc.tr-prose-chat").count()).toBe(0);
});

test("document headings are larger than document body text", async ({ page }) => {
	await openFixtureProject(page);
	await expect(page.getByTestId("welcome")).toBeVisible();

	const measured = await page.evaluate(() => {
		const host = document.createElement("div");
		host.className = "tr-prose-doc";
		host.innerHTML =
			"<h1>h1</h1><h2>h2</h2><h3>h3</h3><h4>h4</h4><h5>h5</h5><h6>h6</h6>" +
			"<p>body</p><pre><code>code</code></pre><p><code>inline</code></p>";
		document.body.appendChild(host);
		const size = (sel: string) =>
			Number.parseFloat(getComputedStyle(host.querySelector(sel) as Element).fontSize);
		const weight = (sel: string) => getComputedStyle(host.querySelector(sel) as Element).fontWeight;
		const ligatures = (sel: string) =>
			getComputedStyle(host.querySelector(sel) as Element).fontVariantLigatures;
		const out = {
			body: size("p"),
			h: [1, 2, 3, 4, 5, 6].map((n) => size(`h${n}`)),
			hWeight: [1, 2, 3, 4, 5, 6].map((n) => weight(`h${n}`)),
			pre: size("pre"),
			inline: size(":not(pre) > code"),
			ligatures: [ligatures("pre"), ligatures("pre code"), ligatures(":not(pre) > code")],
		};
		host.remove();
		return out;
	});

	expect(measured.body).toBe(14);
	expect(measured.h).toEqual([24, 20, 18, 16, 14, 12]);
	for (const [i, size] of measured.h.slice(0, 4).entries())
		expect(size, `h${i + 1} > body`).toBeGreaterThan(measured.body);
	for (let i = 1; i < measured.h.length; i++)
		expect(measured.h[i], `h${i + 1} <= h${i}`).toBeLessThanOrEqual(measured.h[i - 1] as number);
	for (const [i, w] of measured.hWeight.entries())
		expect(Number(w), `h${i + 1} weight`).toBeGreaterThanOrEqual(600);
	expect(measured.pre).toBe(14);
	expect(measured.inline).toBe(13);
	expect(measured.ligatures).toEqual(["none", "none", "none"]);
});

test("the chat prose system stays compact", async ({ page }) => {
	await openFixtureProject(page);
	await expect(page.getByTestId("welcome")).toBeVisible();

	const measured = await page.evaluate(() => {
		const host = document.createElement("div");
		host.className = "tr-prose-chat";
		host.innerHTML =
			"<h1>h1</h1><h2>h2</h2><h3>h3</h3><h6>h6</h6><p>body</p><table><tr><td>x <code>y</code></td></tr></table><pre><code>code</code></pre>";
		document.body.appendChild(host);
		const size = (sel: string) =>
			Number.parseFloat(getComputedStyle(host.querySelector(sel) as Element).fontSize);
		const out = {
			body: size("p"),
			h1: size("h1"),
			h2: size("h2"),
			h3: size("h3"),
			pre: size("pre"),
			preLigatures: getComputedStyle(host.querySelector("pre code") as Element)
				.fontVariantLigatures,
		};
		const scales = [10, 48].map((px) => {
			host.style.setProperty("--tr-font-size-chat", `${px}px`);
			return { px, sizes: ["h1", "h3", "h6", "td", "td code"].map(size), block: size("pre code") };
		});
		host.remove();
		return { out, scales };
	});

	expect(measured.out).toEqual({ body: 14, h1: 18, h2: 14, h3: 12, pre: 14, preLigatures: "none" });
	for (const { px, sizes, block } of measured.scales) {
		for (const [index, base] of [18, 12, 10, 12, 11].entries()) {
			expect(sizes[index]).toBeCloseTo((base * px) / 14);
		}
		expect(block).toBe(14);
	}
});

test("the user-adjustable tokens on :root reach exactly the surfaces they govern", async ({
	page,
}) => {
	await openFixtureProject(page);
	await expect(page.getByTestId("welcome")).toBeVisible();

	const measure = () =>
		page.evaluate(() => {
			const host = document.createElement("div");
			host.innerHTML =
				'<span class="tr-text-ui">ui</span><span class="tr-brand-hero">brand</span>' +
				'<code class="tr-code-text">inline</code><code class="tr-code-text-small">small</code>' +
				'<pre class="tr-code-editor">editor</pre><pre class="tr-code-document">document</pre>' +
				'<div class="tr-prose-chat"><p><code>inline</code></p><pre><code>block</code></pre></div>' +
				'<div class="tr-prose-doc"><pre><code>block</code></pre></div>';
			document.body.appendChild(host);
			const read = (sel: string) => {
				const s = getComputedStyle(host.querySelector(sel) as Element);
				return {
					family: s.fontFamily,
					size: s.fontSize,
					weight: s.fontWeight,
					ligatures: s.fontVariantLigatures,
				};
			};
			const out = {
				ui: read(".tr-text-ui"),
				brand: read(".tr-brand-hero"),
				inline: read(".tr-code-text"),
				small: read(".tr-code-text-small"),
				editor: read(".tr-code-editor"),
				document: read(".tr-code-document"),
				chatInline: read(".tr-prose-chat p code"),
				chatBlock: read(".tr-prose-chat pre code"),
				docBlock: read(".tr-prose-doc pre code"),
				interfaceDefault: getComputedStyle(document.documentElement).getPropertyValue(
					"--tr-font-family-interface-default",
				),
			};
			host.remove();
			return out;
		});

	const defaults = await measure();
	expect(defaults.ui.family).toMatch(INTERFACE_FACE);
	expect(defaults.ui.weight).toBe("370");
	for (const key of ["inline", "editor", "chatBlock", "docBlock"] as const)
		expect(defaults[key], key).toMatchObject({ weight: "400", ligatures: "none" });
	expect(defaults.chatBlock.family).toMatch(CODE_FACE);
	expect(
		[defaults.chatBlock, defaults.docBlock, defaults.document, defaults.editor].map((s) => s.size),
	).toEqual(["14px", "14px", "14px", "12px"]);

	await page.evaluate(() => {
		const root = document.documentElement.style;
		root.setProperty(
			"--tr-font-family-interface",
			'"Courier New", var(--tr-font-family-interface-default)',
		);
		root.setProperty("--tr-font-family-code", "serif");
		root.setProperty("--tr-font-size-code", "16px");
		root.setProperty("--tr-font-weight-offset", "30");
		root.setProperty("--tr-font-ligatures-code", "normal");
	});
	try {
		const changed = await measure();
		expect(changed.ui.family).toMatch(/^"Courier New", /);
		expect(changed.ui.family).toMatch(INTERFACE_FACE);
		expect(changed.ui.weight).toBe("400");
		expect(changed.interfaceDefault).toBe(defaults.interfaceDefault);
		expect(changed.brand, "brand ignores every override").toEqual(defaults.brand);
		expect(changed.chatBlock).toEqual({
			family: "serif",
			size: "16px",
			weight: "430",
			ligatures: "normal",
		});
		expect(
			[changed.docBlock, changed.document, changed.editor].map((s) => s.size),
			"blocks follow the code size, the editor sample stays 2px below it",
		).toEqual(["16px", "16px", "14px"]);
		expect(
			[changed.inline, changed.chatInline, changed.small].map((s) => s.size),
			"inline code keeps its fixed size",
		).toEqual(["13px", "13px", "11px"]);
		expect(changed.inline).toMatchObject({ family: "serif", ligatures: "normal" });
	} finally {
		await page.evaluate(() => {
			for (const token of [
				"--tr-font-family-interface",
				"--tr-font-family-code",
				"--tr-font-size-code",
				"--tr-font-weight-offset",
				"--tr-font-ligatures-code",
			])
				document.documentElement.style.removeProperty(token);
		});
	}
});

test("typography survives a narrow mobile viewport without clipping or overflow", async ({
	page,
}) => {
	await page.setViewportSize({ width: 390, height: 780 });
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await expect(page.getByTestId("center-tabs")).toBeVisible();
	const problems = await page.evaluate(() => {
		const out: string[] = [];
		for (const el of Array.from(document.querySelectorAll("*"))) {
			const style = getComputedStyle(el);
			if (!/hidden|clip/.test(style.overflowY)) continue;
			const over = el.scrollHeight - el.clientHeight;
			if (over > 1 && el.clientHeight > 0)
				out.push(`${el.tagName}[${el.getAttribute("data-testid") ?? ""}] +${over}px`);
		}
		if (document.documentElement.scrollWidth > window.innerWidth + 1)
			out.push(
				`document overflows: ${document.documentElement.scrollWidth} > ${window.innerWidth}`,
			);
		return out;
	});
	expect(problems).toEqual([]);
});

test("bold inside prose changes weight only — in both prose systems", async ({ page }) => {
	await openFixtureProject(page);
	await expect(page.getByTestId("welcome")).toBeVisible();

	const measured = await page.evaluate(() => {
		const read = (el: Element | null) => {
			if (!el) return null;
			const s = getComputedStyle(el);
			return {
				family: s.fontFamily,
				size: s.fontSize,
				weight: s.fontWeight,
				lineHeight: s.lineHeight,
				spacing: s.letterSpacing,
				transform: s.textTransform,
				color: s.color,
			};
		};
		const probe = (root: string) => {
			const host = document.createElement("div");
			host.className = root;
			host.innerHTML =
				"<h1>A <strong>bold</strong> title</h1>" +
				"<table><tbody><tr><td>cell <strong>bold</strong></td></tr></tbody></table>" +
				"<p>body <strong>bold</strong> text</p>" +
				"<p><em><strong>nested</strong></em></p>";
			document.body.appendChild(host);
			const out = {
				h1: read(host.querySelector("h1")),
				h1Strong: read(host.querySelector("h1 strong")),
				cell: read(host.querySelector("td")),
				cellStrong: read(host.querySelector("td strong")),
				body: read(host.querySelector("p")),
				bodyStrong: read(host.querySelector("p strong")),
				nestedStrong: read(host.querySelector("em strong")),
			};
			host.remove();
			return out;
		};
		return { chat: probe("tr-prose-chat"), doc: probe("tr-prose-doc") };
	});

	for (const [system, m] of Object.entries(measured)) {
		expect(m.h1Strong?.size, `${system} h1 strong size`).toBe(m.h1?.size);
		expect(m.h1Strong?.lineHeight, `${system} h1 strong leading`).toBe(m.h1?.lineHeight);
		expect(m.h1Strong?.weight, `${system} h1 strong weight`).toBe("500");
		expect(m.h1?.weight, `${system} h1 weight`).toBe("600");

		expect(m.cellStrong?.size, `${system} cell strong size`).toBe(m.cell?.size);
		expect(m.cellStrong?.lineHeight, `${system} cell strong leading`).toBe(m.cell?.lineHeight);
		expect(m.cellStrong?.weight, `${system} cell strong weight`).toBe("500");

		expect(m.bodyStrong?.size, `${system} body strong size`).toBe(m.body?.size);
		expect(m.bodyStrong?.lineHeight, `${system} body strong leading`).toBe(m.body?.lineHeight);
		expect(m.bodyStrong?.weight, `${system} body strong weight`).toBe("500");

		for (const key of ["family", "spacing", "transform", "color"] as const) {
			expect(m.h1Strong?.[key], `${system} h1 strong ${key}`).toBe(m.h1?.[key]);
			expect(m.cellStrong?.[key], `${system} cell strong ${key}`).toBe(m.cell?.[key]);
			expect(m.nestedStrong?.[key], `${system} nested strong ${key}`).toBe(m.body?.[key]);
		}
	}
});

test("a Tailwind utility at a call site overrides the semantic default it names", async ({
	page,
}) => {
	await openAppFresh(page);

	const measured = await page.evaluate(() => {
		const probe = (className: string) => {
			const el = document.createElement("span");
			el.className = className;
			el.textContent = "probe";
			document.body.appendChild(el);
			const s = getComputedStyle(el);
			const out = { fontStyle: s.fontStyle, fontSize: s.fontSize, lineHeight: s.lineHeight };
			el.remove();
			return out;
		};
		return {
			metadata: probe("tr-text-metadata"),
			metadataItalic: probe("tr-text-metadata italic"),
			metadataSnug: probe("tr-text-metadata leading-snug"),
			ui: probe("tr-text-ui"),
			uiTight: probe("tr-text-ui leading-tight"),
			bare: probe(""),
		};
	});

	expect(measured.metadataItalic.fontStyle).toBe("italic");
	expect(measured.metadata.fontStyle).toBe("normal");
	expect(measured.metadataItalic.fontSize).toBe(measured.metadata.fontSize);
	expect(measured.metadataItalic.lineHeight).toBe(measured.metadata.lineHeight);

	expect(measured.uiTight.lineHeight).toBe("17.5px");
	expect(measured.ui.lineHeight).toBe("18.2px");
	expect(measured.uiTight.fontSize).toBe(measured.ui.fontSize);

	expect(measured.metadataSnug.lineHeight).toBe("16.5px");
	expect(measured.metadataSnug.fontSize).toBe(measured.metadata.fontSize);

	expect(measured.bare.fontSize).toBe("14px");
	expect(measured.metadata.fontSize).toBe("12px");
});
