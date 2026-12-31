import { buildThemeCatalog, installCachedUserThemes, installThemeCatalog } from "./runtime";

export function initializeThemes(): void {
	const bundled = import.meta.glob("./bundled/*.theme.json", {
		eager: true,
		import: "default",
	});

	installThemeCatalog(buildThemeCatalog(bundled));
	installCachedUserThemes();
}
