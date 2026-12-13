# Workspace design system

The authenticated workspace follows the Shopify Admin (Polaris) interaction
and visual language: a dark top bar with one search field, a neutral sidebar
whose sections expand only while active, white cards on a light canvas, one
near-black primary action per view, and color reserved for status.

Public landing pages are not part of this system.

## Files

| File | Purpose |
|---|---|
| `client/src/app/theme/tokens.css` | Design tokens: color, type, spacing, radius, elevation, motion, sizes. Touch devices get 40–44px controls automatically. |
| `client/src/app/theme/components.css` | Buttons, fields, search, cards, page header, tabs, toolbars, tables, pagination, badges, banners, empty/loading/skeleton states, metrics, dialogs, drawers, popovers, toasts, save bar. |
| `client/src/app/layouts/workspace.css` | Application shell: top bar, sidebar, context selectors, settings area, command menu, Home dashboard. |
| `client/src/components.jsx` | React components (below). |
| `client/src/app/navigation/sections.js` | Information architecture and permission rules for every page. |

`styles.css` keeps only page-specific layout (order entry, tracking, imports,
reports). Rules that restyled shared primitives or the old shell were removed;
add new primitive styles to `components.css`, never to a page stylesheet.

Load order (`main.jsx`): `styles.css` → `organization.css` → `tokens.css` →
`components.css` → `workspace.css`. Lazily loaded page stylesheets
(`tracking-redesign.css`, `auto-orders.css`, `telegram.css`,
`delivery-webhooks.css`) read the same tokens.

## Components (`components.jsx`)

| Component | Use |
|---|---|
| `PageHeader` | Title, inline `badges`, description, optional `back` link, actions (secondary first, primary last). |
| `Panel` / `Card` | Card with optional title, subtitle, header action and `footer`. |
| `DataTable` | Index table. `onRowClick` makes the whole row open the record; links and controls inside keep their own behavior. `align: "end"` for amounts. |
| `ColumnPicker` + `useColumnPreferences` | Per-user column visibility, stored in `localStorage`. |
| `Tabs` | View switcher (`role="group"`, `aria-pressed`). `QueueTabs` is an alias. |
| `Badge` / `StatusBadge` | Tone derived from the status (`NEW` → attention, `DELIVERED` → success, `CANCELLED` → critical, …) or `tone="info|success|warning|attention|critical|neutral"`. |
| `ActionMenu`, `Popover` | "More actions" and small contextual choices. Escape, outside click and arrow keys supported. |
| `Modal`, `Drawer`, `ConfirmDialog` | Dialogs; confirm only destructive or irreversible actions. |
| `ToastProvider`, `useToast` | Short success messages. Errors stay inline next to what failed. |
| `SaveBar` | Contextual save bar while a form has unsaved changes. |
| `SearchField`, `Field`, `Select`, `PeriodFilter` | Form controls with labels, hints and errors wired for assistive technology. |
| `Metric` / `MetricCard`, `Skeleton`, `Empty` / `EmptyState`, `ErrorState`, `Banner`, `ErrorBox`, `Loading`, `Pagination` | Feedback and summary blocks. |

## Navigation

Main sections: Home, Orders, Operations, Customers, Products, Finance,
Analytics, Team; Settings and Platform sit at the bottom of the sidebar.

- A section item opens its index page (or its first permitted page). Its
  other pages are listed beneath it only while the section is active.
- Every entry keeps its route, so bookmarks and deep links still work; legacy
  aliases (`/orders`, `/settings/users`, `/tamqo`, …) still redirect.
- Pages are filtered by `mayOpen()`: permissions, role, enabled modules,
  legacy-only pages and the selected business. Backend authorization is
  unchanged and remains the actual guard.
- `/settings` lists every settings category the member may open, with what it
  controls; each category page shows the settings list beside it.
- The command menu (Ctrl/⌘ K) finds permitted pages by name or keyword,
  runs frequent actions (create order, record sale, add expense, open assigned
  work) and searches orders, customers and catalog records. ↑/↓ move, Enter
  opens.

## Rules of thumb

- One primary button per view: the next step of the task.
- Destructive actions go in More actions and ask for confirmation.
- Show status with `Badge`; do not invent colors.
- Use the server's reporting values. Gross sales (confirmed orders), net
  sales (delivered or activated, after refunds) and collected cash are
  different numbers; label them as such.
- Use logical properties (`inset-inline-start`, `padding-inline`) so Arabic
  (RTL) screens lay out correctly.
