import { expect, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { headlessReact } from "../settingsKit/settingsFakeDom.test";
import { expandFolds, useFold } from "./foldState";

const { container } = headlessReact();

test("expanding folds opens a mounted fold and one that mounts later", async () => {
	const seen: Record<string, boolean> = {};
	function Fold({ id }: { id: string }) {
		const [expanded] = useFold(id);
		seen[id] = expanded;
		return null;
	}
	const root = createRoot(container());
	await act(async () => root.render(<Fold id="fold-test:mounted" />));
	expect(seen["fold-test:mounted"]).toBe(false);

	await act(async () => expandFolds(["fold-test:mounted", "fold-test:later"]));
	expect(seen["fold-test:mounted"]).toBe(true);

	await act(async () =>
		root.render(
			<>
				<Fold id="fold-test:mounted" />
				<Fold id="fold-test:later" />
			</>,
		),
	);
	expect(seen["fold-test:later"]).toBe(true);
	await act(async () => root.unmount());
});
