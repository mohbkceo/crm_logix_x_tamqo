import {
  cloneElement,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AlertCircle,
  ArrowDownLeft,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Inbox,
  LoaderCircle,
  MoreHorizontal,
  Search,
  X,
} from "lucide-react";
import { Link } from "react-router-dom";
import { money, number, human } from "./api";

/*
 * Shared design-system components. Pages compose these instead of styling
 * their own buttons, cards, tables, tabs, menus and feedback, so behavior
 * and appearance stay identical across the workspace. Styles live in
 * app/theme/components.css and read the tokens in app/theme/tokens.css.
 */

// ---------- Status badges ----------
const toneAliases = {
  info: "tone-info",
  success: "tone-success",
  warning: "tone-warning",
  attention: "tone-attention",
  critical: "tone-critical",
  danger: "tone-critical",
  neutral: "tone-neutral",
};
// A status label. The tone is derived from the status value (NEW, DELIVERED,
// CANCELLED, …) unless one is given: info, success, warning, attention,
// critical or neutral.
export function Badge({ children, tone = "", dot = false }) {
  const tones = toneAliases[tone] || tone || String(children).toLowerCase();
  return (
    <span className={`badge ${tones}`}>
      {dot && <span className="badge-dot" aria-hidden="true" />}
      {human(children)}
    </span>
  );
}
export const StatusBadge = Badge;

// ---------- Feedback ----------
export function ErrorBox({ error }) {
  return error ? (
    <div className="error" role="alert">
      <AlertCircle size={16} />
      <span>{error}</span>
    </div>
  ) : null;
}
// A banner for page-level information: tone info, success, warning, critical.
export function Banner({ tone = "info", title, children, action, onDismiss }) {
  const className =
    tone === "critical" ? "error" : tone === "success" ? "success" : `banner ${tone}`;
  return (
    <div className={className} role={tone === "critical" ? "alert" : "status"}>
      <AlertCircle size={16} />
      <div style={{ flex: 1, minWidth: 0 }}>
        {title && <strong style={{ display: "block" }}>{title}</strong>}
        {children}
        {action && <div style={{ marginTop: 8 }}>{action}</div>}
      </div>
      {onDismiss && (
        <button type="button" className="icon-button" aria-label="Dismiss" onClick={onDismiss}>
          <X size={16} />
        </button>
      )}
    </div>
  );
}
// Next step shown for each structured shipping error action.
const shippingActions = {
  CHOOSE_PICKUP_HUB: "Edit the order and choose a pickup office.",
  CHANGE_DELIVERY_TYPE:
    "Edit the order: choose another commune or office, or switch the delivery type.",
  UPDATE_HUB_MAPPING:
    "Choose an office on the order, or ask an administrator to update the ABEX mappings in Delivery agencies.",
  EDIT_ADDRESS: "Edit the order and correct the wilaya or commune.",
  EDIT_ORDER: "Edit the order and correct the information mentioned above.",
  CHECK_CREDENTIALS:
    "An administrator must check the ABEX credentials in Delivery agencies.",
  CONTACT_ADMIN: "Contact your administrator.",
  VERIFY_SHIPMENT:
    "Do not create the parcel again yet. Use Refresh tracking to check whether it already exists.",
  RETRY_LATER: "Nothing was created. You can try again in a moment.",
  USE_COURIER_PORTAL: "Handle this parcel in the ABEX portal.",
};
// A shipping problem with its Arabic text, next step and support reference.
// `info` is the structured error; `fallback` is used for plain messages.
export function ShippingError({ info, fallback, prefix = "" }) {
  const message = info?.message || fallback;
  if (!message) return null;
  const step = shippingActions[info?.action];
  return (
    <div className="error shipping-error" role="alert">
      <AlertCircle size={16} />
      <div>
        <span>
          {prefix}
          {message}
        </span>
        {info?.messageAr && (
          <span dir="rtl" lang="ar">
            {info.messageAr}
          </span>
        )}
        {step && <small>{step}</small>}
        {info?.requestId && <small>Reference: {info.requestId}</small>}
      </div>
    </div>
  );
}

// ---------- Loading, empty and error states ----------
export function Loading() {
  return (
    <div className="loading" role="status">
      <LoaderCircle size={16} className="spin" />
      Loading workspace data…
    </div>
  );
}
// Placeholder shapes shown while the first data of a card loads.
export function Skeleton({ lines = 3, title = true }) {
  return (
    <div className="skeleton-card" aria-hidden="true">
      {title && <span className="skeleton skeleton-title" />}
      {Array.from({ length: lines }, (_, i) => (
        <span
          key={i}
          className={`skeleton skeleton-line ${i % 3 === 0 ? "wide" : i % 3 === 2 ? "short" : ""}`}
        />
      ))}
    </div>
  );
}
export const LoadingSkeleton = Skeleton;
export function Empty({
  title = "Nothing here yet",
  text,
  description,
  action,
  icon: Icon = Inbox,
  heading = "h3",
}) {
  const Heading = heading;
  return (
    <div className="empty">
      <div className="empty-icon">
        <Icon size={20} />
      </div>
      <Heading className="empty-title">{title}</Heading>
      <p>{text || description || "Records will appear here as your business grows."}</p>
      {action}
    </div>
  );
}
export const EmptyState = Empty;
export function ErrorState({ error, onRetry }) {
  if (!error) return null;
  return (
    <div className="empty" role="alert">
      <div className="empty-icon">
        <AlertCircle size={20} />
      </div>
      <h3>This information could not be loaded</h3>
      <p>{error}</p>
      {onRetry && (
        <button type="button" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}

// ---------- Form fields ----------
export function Field({ label, children, hint, error }) {
  const id = useId();
  const description = [hint && id + "-hint", error && id + "-error"]
    .filter(Boolean)
    .join(" ");
  return (
    <label className="field">
      <span id={id}>{label}</span>
      {cloneElement(children, {
        "aria-labelledby": id,
        ...(description ? { "aria-describedby": description } : {}),
        ...(error ? { "aria-invalid": true } : {}),
      })}
      {hint && <small id={id + "-hint"}>{hint}</small>}
      {error && (
        <small className="field-error" id={id + "-error"}>
          {error}
        </small>
      )}
    </label>
  );
}
export function Select({ options, ...props }) {
  return (
    <select {...props}>
      {options.map((o) =>
        typeof o === "string" ? (
          <option key={o} value={o}>
            {human(o)}
          </option>
        ) : (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ),
      )}
    </select>
  );
}
// A search box with a leading icon. `label` is its accessible name.
export function SearchField({ label, value, onChange, placeholder, autoFocus, ...props }) {
  return (
    <div className="search-input">
      <Search size={16} aria-hidden="true" />
      <input
        type="search"
        aria-label={label}
        placeholder={placeholder || label}
        value={value}
        autoFocus={autoFocus}
        onChange={(event) => onChange(event.target.value)}
        {...props}
      />
    </div>
  );
}
export function PeriodFilter({ value, onChange }) {
  return (
    <div className="period-filter">
      <Select
        aria-label="Reporting period"
        value={value.period}
        onChange={(e) => onChange({ ...value, period: e.target.value })}
        options={[
          { value: "today", label: "Today" },
          { value: "yesterday", label: "Yesterday" },
          { value: "7d", label: "Last 7 days" },
          { value: "30d", label: "Last 30 days" },
          { value: "month", label: "This month" },
          { value: "lastMonth", label: "Last month" },
          { value: "year", label: "This year" },
          { value: "custom", label: "Custom range" },
        ]}
      />
      {value.period === "custom" && (
        <>
          <input
            aria-label="Start date"
            type="date"
            value={value.start || ""}
            onChange={(e) => onChange({ ...value, start: e.target.value })}
          />
          <span>to</span>
          <input
            aria-label="End date"
            type="date"
            value={value.end || ""}
            onChange={(e) => onChange({ ...value, end: e.target.value })}
          />
        </>
      )}
    </div>
  );
}

// ---------- Metrics ----------
const formatValue = (value, format) =>
  format === "money"
    ? money(value)
    : format === "percent"
      ? `${number(value)}%`
      : format === "text"
        ? value
        : number(value);
export function Metric({
  label,
  value,
  format = "number",
  change,
  caption,
  icon: Icon,
  to,
}) {
  const body = (
    <>
      <div className="metric-label">
        {label}
        {Icon && <Icon size={16} aria-hidden="true" />}
      </div>
      <div className="metric-value">{formatValue(value, format)}</div>
      <div className="metric-foot">
        {change !== undefined ? (
          <>
            <span className={`change ${change < 0 ? "negative" : ""}`}>
              {change == null ? (
                "New"
              ) : change < 0 ? (
                <ArrowDownLeft size={12} />
              ) : (
                <ArrowUpRight size={12} />
              )}{" "}
              {change == null ? "" : `${Math.abs(change)}%`}
            </span>{" "}
            <span>vs. previous period</span>
          </>
        ) : (
          caption || "Selected reporting period"
        )}
      </div>
    </>
  );
  return to ? (
    <Link className="metric metric-link" to={to}>
      {body}
    </Link>
  ) : (
    <div className="metric">{body}</div>
  );
}
export const MetricCard = Metric;

// ---------- Cards ----------
export function Panel({ title, subtitle, children, action, className = "", footer }) {
  return (
    <section className={`panel ${className}`}>
      {(title || action) && (
        <div className="panel-head">
          <div>
            {title && <h2>{title}</h2>}
            {subtitle && <p>{subtitle}</p>}
          </div>
          {action}
        </div>
      )}
      {children}
      {footer && <div className="panel-footer">{footer}</div>}
    </section>
  );
}
export const Card = Panel;

// ---------- Tables ----------
// `onRowClick(row)` makes a whole row open its record; a link inside the
// row stays the keyboard and screen-reader path to the same destination.
export function DataTable({
  columns,
  rows,
  empty = "No records match this view.",
  emptyText = "Try another period or add your first record.",
  rowKey = "_id",
  onRowClick,
  rowClassName,
  label = "Scrollable records",
}) {
  if (!rows?.length) return <Empty title={empty} text={emptyText} />;
  return (
    <div className="table-wrap" role="region" aria-label={label} tabIndex={0}>
      <table>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} scope="col" className={c.align === "end" ? "num" : undefined}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr
              key={row[rowKey] || i}
              className={[onRowClick ? "clickable" : "", rowClassName?.(row) || ""].join(" ").trim() || undefined}
              onClick={
                onRowClick
                  ? (event) => {
                      // Controls inside the row keep their own behavior.
                      if (event.target.closest("a, button, input, select, label, textarea, summary")) return;
                      if (window.getSelection()?.toString()) return;
                      onRowClick(row, event);
                    }
                  : undefined
              }
            >
              {columns.map((c) => (
                <td key={c.key} className={c.align === "end" ? "num" : undefined}>
                  {c.render ? c.render(row) : (row[c.key] ?? "—")}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
export function Pagination({ page, limit, total, onChange }) {
  return (
    <div className="pagination">
      <span>
        {total
          ? `${(page - 1) * limit + 1}–${Math.min(page * limit, total)} of ${number(total)}`
          : "0 records"}
      </span>
      <div>
        <button
          type="button"
          aria-label="Previous page"
          disabled={page === 1}
          onClick={() => onChange(page - 1)}
        >
          <ChevronLeft size={16} />
        </button>
        <span>
          Page {page} of {Math.max(1, Math.ceil(total / limit))}
        </span>
        <button
          type="button"
          aria-label="Next page"
          disabled={page * limit >= total}
          onClick={() => onChange(page + 1)}
        >
          <ChevronRight size={16} />
        </button>
      </div>
    </div>
  );
}

// ---------- Tabs ----------
// View switcher. Buttons expose aria-pressed inside a labelled group.
export function Tabs({ label, options, value, onChange, className = "" }) {
  return (
    <div className={`tabs erp-tabs ${className}`} role="group" aria-label={label}>
      {options.map(([key, name, count]) => (
        <button
          key={key}
          type="button"
          className={key === value ? "active" : ""}
          aria-pressed={value === key}
          onClick={() => onChange(key)}
        >
          {name}
          {count !== undefined && count !== null && <span className="tab-count">{number(count)}</span>}
        </button>
      ))}
    </div>
  );
}

// ---------- Dialogs ----------
export function Modal({ title, children, onClose, wide = false, drawer = false, className = "" }) {
  const dialog = useRef();
  const titleId = useId();
  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element?.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      className={[wide && "wide", drawer && "drawer", className].filter(Boolean).join(" ")}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <header>
        <h2 id={titleId}>{title}</h2>
        <button
          type="button"
          className="icon-button"
          aria-label="Close dialog"
          onClick={onClose}
        >
          <X size={18} />
        </button>
      </header>
      {children}
    </dialog>
  );
}
export function Drawer(props) {
  return <Modal {...props} drawer />;
}
// Confirmation for destructive or irreversible actions only.
export function ConfirmDialog({
  title,
  children,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  destructive = false,
  busy = false,
  onConfirm,
  onClose,
}) {
  return (
    <Modal title={title} onClose={() => !busy && onClose()}>
      <div className="modal-body">
        {typeof children === "string" ? <p>{children}</p> : children}
        <div className="modal-actions">
          <button type="button" disabled={busy} onClick={onClose}>
            {cancelLabel}
          </button>
          <button
            type="button"
            className={destructive ? "danger" : "primary"}
            disabled={busy}
            onClick={onConfirm}
          >
            {busy ? "Working…" : confirmLabel}
          </button>
        </div>
      </div>
    </Modal>
  );
}

// ---------- Popover & action menu ----------
// A disclosure anchored to its trigger. Closes on Escape, outside click and
// after choosing an item.
export function Popover({ label, trigger, children, align = "end", className = "", triggerClassName = "" }) {
  const ref = useRef(null);
  useEffect(() => {
    function onDocument(event) {
      if (ref.current?.open && !ref.current.contains(event.target)) ref.current.open = false;
    }
    document.addEventListener("pointerdown", onDocument);
    return () => document.removeEventListener("pointerdown", onDocument);
  }, []);
  return (
    <details
      ref={ref}
      className={`popover ${className}`}
      onKeyDown={(event) => {
        if (event.key === "Escape" && ref.current.open) {
          event.stopPropagation();
          ref.current.open = false;
          ref.current.querySelector("summary")?.focus();
        }
        if (["ArrowDown", "ArrowUp"].includes(event.key) && ref.current.open) {
          const items = [...ref.current.querySelectorAll(".popover-panel > :is(a, button):not(:disabled)")];
          if (!items.length) return;
          event.preventDefault();
          const index = items.indexOf(document.activeElement);
          const next =
            event.key === "ArrowDown"
              ? items[(index + 1) % items.length]
              : items[(index - 1 + items.length) % items.length];
          next.focus();
        }
      }}
    >
      <summary className={`button-link ${triggerClassName}`} aria-label={label}>
        {trigger}
      </summary>
      <div
        className={`popover-panel ${align === "start" ? "align-start" : ""}`}
        onClick={(event) => {
          if (event.target.closest("a, button")) ref.current.open = false;
        }}
      >
        {children}
      </div>
    </details>
  );
}
// "More actions" menu. `items`: [{ label, onClick | to, icon, destructive,
// disabled, hidden }]; hidden or empty lists render nothing.
export function ActionMenu({ label = "More actions", items, align = "end", iconOnly = false }) {
  const visible = items.filter((item) => item && !item.hidden);
  if (!visible.length) return null;
  return (
    <Popover
      label={label}
      align={align}
      triggerClassName={iconOnly ? "icon-trigger" : ""}
      trigger={
        iconOnly ? (
          <MoreHorizontal size={16} aria-hidden="true" />
        ) : (
          <>
            {label}
            <ChevronRight size={14} className="menu-chevron" aria-hidden="true" />
          </>
        )
      }
    >
      {visible.map((item) => {
        const Icon = item.icon;
        const content = (
          <>
            {Icon && <Icon size={16} aria-hidden="true" />}
            {item.label}
          </>
        );
        return item.to ? (
          <Link key={item.label} to={item.to} state={item.state} className={item.destructive ? "danger-text" : ""}>
            {content}
          </Link>
        ) : (
          <button
            key={item.label}
            type="button"
            className={item.destructive ? "danger-text" : ""}
            disabled={item.disabled}
            onClick={item.onClick}
          >
            {content}
          </button>
        );
      })}
    </Popover>
  );
}

// ---------- Toasts ----------
const ToastContext = createContext(() => {});
export const useToast = () => useContext(ToastContext);
// Short confirmations after an action ("Order updated."). Errors stay
// inline next to what failed.
export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const dismiss = useCallback(
    (id) => setToasts((current) => current.filter((toast) => toast.id !== id)),
    [],
  );
  const show = useCallback(
    (message, { tone = "default", duration = 4000 } = {}) => {
      const id = Math.random().toString(36).slice(2);
      setToasts((current) => [...current.slice(-2), { id, message, tone }]);
      window.setTimeout(() => dismiss(id), duration);
    },
    [dismiss],
  );
  return (
    <ToastContext.Provider value={show}>
      {children}
      <div className="toast-region" role="status" aria-live="polite">
        {toasts.map((toast) => (
          <div key={toast.id} className={`toast ${toast.tone}`}>
            <span>{toast.message}</span>
            <button type="button" aria-label="Dismiss notification" onClick={() => dismiss(toast.id)}>
              <X size={14} />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

// ---------- Contextual save bar ----------
// Shown while a form has unsaved changes. Discard restores the saved values.
export function SaveBar({ dirty, busy = false, onSave, onDiscard, message = "Unsaved changes", saveLabel = "Save" }) {
  if (!dirty) return null;
  return (
    <div className="save-bar" role="region" aria-label="Unsaved changes">
      <span>
        <AlertCircle size={16} aria-hidden="true" />
        {message}
      </span>
      <div className="button-group">
        {onDiscard && (
          <button type="button" disabled={busy} onClick={onDiscard}>
            Discard
          </button>
        )}
        <button type="button" className="primary" disabled={busy} onClick={onSave}>
          {busy ? "Saving…" : saveLabel}
        </button>
      </div>
    </div>
  );
}

// ---------- Page structure ----------
export function PageHeader({
  eyebrow,
  title,
  description,
  children,
  heading = "h1",
  back,
  badges,
}) {
  const Heading = heading;
  return (
    <div className="page-heading">
      <div>
        {back && (
          <Link className="back-link" to={back.to} state={back.state}>
            <ArrowLeft size={15} aria-hidden="true" />
            {back.label}
          </Link>
        )}
        {eyebrow && <div className="eyebrow">{eyebrow}</div>}
        <Heading>
          {title}
          {badges}
        </Heading>
        {description && <p>{description}</p>}
      </div>
      <div className="page-actions">{children}</div>
    </div>
  );
}
export function ViewLink({ to, children = "View all" }) {
  return (
    <Link className="text-link" to={to}>
      {children}
      <ArrowRight size={14} />
    </Link>
  );
}

// Remembers a set of visible table columns per user and list.
export function useColumnPreferences(storageKey, columns, defaults) {
  const [hidden, setHidden] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || "null");
      return Array.isArray(saved) ? saved : defaults;
    } catch {
      return defaults;
    }
  });
  const toggle = useCallback(
    (key) =>
      setHidden((current) => {
        const next = current.includes(key) ? current.filter((k) => k !== key) : [...current, key];
        localStorage.setItem(storageKey, JSON.stringify(next));
        return next;
      }),
    [storageKey],
  );
  const visible = useMemo(() => columns.filter((c) => !hidden.includes(c.key)), [columns, hidden]);
  return { visible, hidden, toggle };
}
// Column visibility menu for index tables.
export function ColumnPicker({ columns, hidden, onToggle, locked = [] }) {
  return (
    <Popover label="Choose columns" trigger={<>Columns</>} className="column-picker">
      <span className="menu-label">Show columns</span>
      {columns
        .filter((c) => typeof c.label === "string" && !locked.includes(c.key))
        .map((c) => (
          <label key={c.key} className="menu-item checkbox-field">
            <input type="checkbox" checked={!hidden.includes(c.key)} onChange={() => onToggle(c.key)} />
            {c.label}
          </label>
        ))}
    </Popover>
  );
}

export const revenueColumns = [
  { key: "name", label: "Name" },
  { key: "totalOrders", label: "Orders", render: (r) => number(r.totalOrders) },
  { key: "netSales", label: "Net sales", render: (r) => money(r.netSales) },
  { key: "totalCustomers", label: "Customers" },
  {
    key: "averageOrderValue",
    label: "Avg. order",
    render: (r) => money(r.averageOrderValue),
  },
  {
    key: "confirmationRate",
    label: "Confirmed",
    render: (r) => `${r.confirmationRate}%`,
  },
  {
    key: "deliverySuccessRate",
    label: "Delivered",
    render: (r) => `${r.deliverySuccessRate}%`,
  },
  {
    key: "cancellationRate",
    label: "Cancelled",
    render: (r) => `${r.cancellationRate}%`,
  },
  { key: "returnRate", label: "Returned", render: (r) => `${r.returnRate}%` },
];
