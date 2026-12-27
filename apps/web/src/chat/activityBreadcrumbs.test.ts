import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
	ActivityBreadcrumbBar,
	type ActivityBreadcrumbDescriptor,
	type ActivityBreadcrumbGeometry,
	ActivityBreadcrumbTrail,
	compressBreadcrumbPath,
	deriveActiveBreadcrumbPath,
	isCompactBreadcrumbWidth,
} from "./activityBreadcrumbs";

const node = (
	id: string,
	kind: ActivityBreadcrumbDescriptor["kind"],
	top: number,
	bottom: number,
	parentId?: string,
): ActivityBreadcrumbGeometry => ({
	id,
	...(parentId ? { parentId } : {}),
	kind,
	label: id,
	meta: "",
	expanded: true,
	top,
	bottom,
});

describe("activity breadcrumb path", () => {
	test("derives the deepest connected expanded path crossing the sticky boundary", () => {
		const path = deriveActiveBreadcrumbPath(
			[
				node("activity", "activity", -100, 500),
				node("thinking", "thinking", -60, 400, "activity"),
				node("tool", "tool", -20, 300, "thinking"),
				node("next-thinking", "thinking", 320, 480, "activity"),
			],
			0,
		);

		expect(path.map((segment) => segment.id)).toEqual(["activity", "thinking", "tool"]);
	});

	test("removes folded nodes and ends the trail outside an expanded subtree", () => {
		const foldedTool = { ...node("tool", "tool", -20, 300, "thinking"), expanded: false };
		expect(
			deriveActiveBreadcrumbPath(
				[
					node("activity", "activity", -100, 500),
					node("thinking", "thinking", -60, 400, "activity"),
					foldedTool,
				],
				0,
			).map((segment) => segment.id),
		).toEqual(["activity", "thinking"]);
		expect(deriveActiveBreadcrumbPath([node("past", "activity", -500, -1)], 0)).toEqual([]);
	});

	test("compresses only middle ancestry while preserving root and active leaf", () => {
		const path = [
			node("activity", "activity", 0, 1),
			node("thinking", "thinking", 0, 1, "activity"),
			node("tool", "tool", 0, 1, "thinking"),
		];
		expect(compressBreadcrumbPath(path, false).map((segment) => segment.id)).toEqual([
			"activity",
			"thinking",
			"tool",
		]);
		expect(compressBreadcrumbPath(path, true).map((segment) => segment.id)).toEqual([
			"activity",
			"ellipsis",
			"tool",
		]);
	});

	test("uses one-line middle compression only on narrow scrollers", () => {
		expect(isCompactBreadcrumbWidth(768)).toBe(false);
		expect(isCompactBreadcrumbWidth(390)).toBe(true);
	});

	test("mounts no sticky overlay until a transcript scroller is available", () => {
		expect(
			renderToStaticMarkup(
				createElement(ActivityBreadcrumbTrail, {
					scroller: null,
					measureClassName: "mx-auto",
					onReveal: () => undefined,
				}),
			),
		).toBe("");
	});

	test("renders one labelled root-to-leaf navigation row with separate fold controls", () => {
		const html = renderToStaticMarkup(
			createElement(ActivityBreadcrumbBar, {
				segments: [
					{ ...node("7 steps", "activity", 0, 1), meta: "read ×4" },
					{ ...node("Thinking", "thinking", 0, 1, "7 steps"), meta: "1 step · bash" },
					{ ...node("bash", "tool", 0, 1, "Thinking"), meta: "bun test watch.test.ts" },
				],
				measureClassName: "mx-auto",
				onJump: () => {},
				onToggle: () => {},
			}),
		);

		expect(html).toContain('aria-label="Current chat activity path"');
		expect(html).toContain('data-testid="activity-breadcrumb-trail"');
		expect(html).toContain('aria-label="Jump to Thinking"');
		expect(html).toContain('aria-label="Collapse Thinking"');
		expect(html).toContain("bun test watch.test.ts");
	});
});
