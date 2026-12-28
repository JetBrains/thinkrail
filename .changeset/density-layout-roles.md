---
"@thinkrail/extension-sdk": patch
---

`theme.css` maps ThinkRail's density layout roles, so a web half can size rows with the same utilities the
app uses — `h-`/`min-h-menu-row`, `min-h-panel-two-line-row`, `min-h-activity-row`, `min-h-settings-list-row`,
`py-settings-row-inset`, `gap-panel-section` and `mt-`/`pt-settings-group` — and follow the user's
Settings → Appearance → Density choice. Every layout-role mapping now falls back to the role's default
size, so a web half that uses a role still renders at ThinkRail's default density on a host that predates it.
