const SELECTED_TAB = '[data-key-scope="settings.nav"] > [role="tab"][aria-selected="true"]';

export function focusSelectedSettingsTab(root: ParentNode | null | undefined): boolean {
	const tab = root?.querySelector<HTMLElement>(SELECTED_TAB);
	tab?.focus();
	return tab != null;
}
