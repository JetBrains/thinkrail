import { expect, test } from "bun:test";
import { hashedFileNames } from "./hashedAssets";

const chunk = (fileName: string, preliminaryFileName: string) =>
	({ type: "chunk", fileName, preliminaryFileName }) as const;
const asset = (fileName: string) => ({ type: "asset", fileName }) as const;

test("lists only the files whose name the build derived from their content", () => {
	expect(
		hashedFileNames({ assetFileNames: "assets/[name]-[hash][extname]" }, [
			asset("index.html"),
			asset("assets/index-lidccpnp.css"),
			asset("assets/notes.txt"),
			chunk("assets/index-lidccpnp.js", "assets/index-!~{001}~.js"),
			chunk("assets/chunk-ChatView.js", "assets/chunk-ChatView.js"),
		]),
	).toEqual(["assets/index-lidccpnp.css", "assets/index-lidccpnp.js"]);
});

test("a build that names its assets without a hash lists none of them", () => {
	expect(
		hashedFileNames({ assetFileNames: "assets/[name][extname]" }, [
			asset("assets/style-ChatView.css"),
		]),
	).toEqual([]);
});
