import { expect, test } from "bun:test";
import { parseVerdict } from "./reviewVerdict";

const ID = "t_1";
const TITLE = "Wire login redirect";

test("parseVerdict extracts a fenced json verdict and stamps host-owned id/title", () => {
	const finalText = [
		"Here is my review.",
		"```json",
		'{ "verdict": "request_changes", "summary": "off-by-one", "findings": [',
		'  { "id": "f1", "path": "src/a.ts", "startLine": 4, "endLine": 6, "body": "loop bound" } ] }',
		"```",
	].join("\n");
	const result = parseVerdict(finalText, ID, TITLE);
	expect(result).not.toBeNull();
	expect(result?.itemId).toBe(ID);
	expect(result?.itemTitle).toBe(TITLE);
	expect(result?.verdict).toBe("request_changes");
	expect(result?.findings[0]).toEqual({
		id: "f1",
		kind: "inline",
		body: "loop bound",
		path: "src/a.ts",
		startLine: 4,
		endLine: 6,
	});
});

test("parseVerdict reads a reviewer's backslashes as path separators", () => {
	const result = parseVerdict(
		JSON.stringify({
			verdict: "request_changes",
			findings: [{ id: "f1", path: "src\\x.ts", startLine: 2, body: "b" }],
			readingOrder: [{ path: "C:\\repo\\src\\x.ts", why: "w" }],
		}),
		ID,
		TITLE,
	);
	expect(result?.findings[0]?.path).toBe("src/x.ts");
	expect(result?.readingOrder).toEqual([{ path: "C:/repo/src/x.ts", why: "w" }]);
});

test("parseVerdict accepts an approve with no findings and no fence (bare json)", () => {
	const result = parseVerdict('{ "verdict": "approve", "findings": [] }', ID, TITLE);
	expect(result?.verdict).toBe("approve");
	expect(result?.findings).toEqual([]);
});

test("parseVerdict rejects malformed / missing / bad-verdict output", () => {
	expect(parseVerdict(undefined, ID, TITLE)).toBeNull();
	expect(parseVerdict("no json here", ID, TITLE)).toBeNull();
	expect(parseVerdict("```json\nnot json\n```", ID, TITLE)).toBeNull();
	expect(parseVerdict('{ "verdict": "maybe", "findings": [] }', ID, TITLE)).toBeNull();
	expect(
		parseVerdict('{ "verdict": "approve", "findings": [ { "id": "f1" } ] }', ID, TITLE),
	).toBeNull();
});

test("parseVerdict strips a model-supplied host-only field (blockedByOpenFindings)", () => {
	const result = parseVerdict(
		'{ "verdict": "approve", "findings": [], "blockedByOpenFindings": 5 }',
		ID,
		TITLE,
	);
	expect(result?.verdict).toBe("approve");
	// The host owns this field; a hallucinated value must not survive an approve and mislead the card.
	expect(result?.blockedByOpenFindings).toBeUndefined();
});

test("parseVerdict defaults a finding's kind and drops absent location fields", () => {
	const result = parseVerdict(
		'{ "verdict": "request_changes", "findings": [ { "id": "f1", "body": "no location" } ] }',
		ID,
		TITLE,
	);
	expect(result?.findings[0]).toEqual({ id: "f1", kind: "inline", body: "no location" });
});

test("parseVerdict reads the last json fence, so a report may quote json before its findings", () => {
	const finalText = [
		"Finding: the config example is wrong:",
		"```json",
		'{ "verdict": "approve", "findings": [] }',
		"```",
		"Verdict: Request changes",
		"```json",
		'{ "verdict": "request_changes", "findings": [ { "id": "f1", "body": "Blocking: wrong default." } ] }',
		"```",
	].join("\n");
	expect(parseVerdict(finalText, ID, TITLE)?.verdict).toBe("request_changes");
});
