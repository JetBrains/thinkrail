import { expect, spyOn, test } from "bun:test";
import { ErrorBoundary, isChunkLoadError, setErrorBoundaryReporter } from "./ErrorBoundary";

test("classifies failed dynamic imports (stale Vite chunk / 504) as chunk-load errors", () => {
	expect(
		isChunkLoadError(
			new Error("Failed to fetch dynamically imported module: http://localhost/src/panels/X.tsx"),
		),
	).toBe(true);
	expect(isChunkLoadError(new Error("504 (Outdated Optimize Dep)"))).toBe(true);
	expect(isChunkLoadError(new Error("error loading dynamically imported module"))).toBe(true);
	expect(isChunkLoadError(new Error("Importing a module script failed."))).toBe(true);
});

test("treats ordinary render errors as non-chunk (in-place retry, not reload)", () => {
	expect(isChunkLoadError(new Error("Cannot read properties of undefined (reading 'title')"))).toBe(
		false,
	);
	expect(isChunkLoadError(new TypeError("x.localeCompare is not a function"))).toBe(false);
});

test("tolerates non-Error throwables", () => {
	expect(isChunkLoadError("Failed to fetch dynamically imported module")).toBe(true);
	expect(isChunkLoadError(null)).toBe(false);
	expect(isChunkLoadError(undefined)).toBe(false);
});

test("a caught render error reaches the installed reporter with its untranslated report id", () => {
	const seen: Array<[Error, string | undefined]> = [];
	const consoleError = spyOn(console, "error").mockImplementation(() => {});
	try {
		setErrorBoundaryReporter((error, reportId) => {
			seen.push([error, reportId]);
			throw new Error("reporter failure must not escape");
		});
		const boom = new Error("boom");
		new ErrorBoundary({ label: "Чат", reportId: "chat", children: null }).componentDidCatch(boom, {
			componentStack: "",
		});
		setErrorBoundaryReporter(null);
		new ErrorBoundary({ children: null }).componentDidCatch(boom, { componentStack: "" });
		expect(seen).toEqual([[boom, "chat"]]);
	} finally {
		setErrorBoundaryReporter(null);
		consoleError.mockRestore();
	}
});
