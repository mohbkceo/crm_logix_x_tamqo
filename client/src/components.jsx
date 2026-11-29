import { useEffect, useRef, useId, cloneElement } from "react";
import {
  AlertCircle,
  ArrowDownLeft,
  ArrowUpRight,
  Inbox,
  LoaderCircle,
  X,
  ChevronLeft,
  ChevronRight,
  ArrowRight,
} from "lucide-react";
import { Link } from "react-router-dom";
import { money, number, human } from "./api";
export function Badge({ children, tone = "" }) {
  return (
    <span className={`badge ${tone || String(children).toLowerCase()}`}>
      {human(children)}
    </span>
  );
}
export function ErrorBox({ error }) {
  return error ? (
    <div className="error" role="alert">
      <AlertCircle size={17} />
      <span>{error}</span>
    </div>
  ) : null;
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
      <AlertCircle size={17} />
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
export function Loading() {
  return (
    <div className="loading" role="status">
      <LoaderCircle size={16} className="spin" />
      Loading workspace data…
    </div>
  );
}
export function Empty({
  title = "Nothing here yet",
  text = "Records will appear here as your business grows.",
  action,
}) {
  return (
    <div className="empty">
      <div className="empty-icon">
        <Inbox size={20} />
      </div>
      <h3>{title}</h3>
      <p>{text}</p>
      {action}
    </div>
  );
}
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
export function Metric({
  label,
  value,
  format = "number",
  change,
  caption,
  icon: Icon,
}) {
  return (
    <div className="metric">
      <div className="metric-label">
        {label}
        {Icon && <Icon size={16} />}
      </div>
      <div className="metric-value">
        {format === "money"
          ? money(value)
          : format === "percent"
            ? `${number(value)}%`
            : number(value)}
      </div>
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
            </span>
            <span>vs. previous period</span>
          </>
        ) : (
          caption || "Selected reporting period"
        )}
      </div>
    </div>
  );
}
export function Panel({ title, subtitle, children, action, className = "" }) {
  return (
    <section className={`panel ${className}`}>
      <div className="panel-head">
        <div>
          <h2>{title}</h2>
          {subtitle && <p>{subtitle}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}
export function DataTable({
  columns,
  rows,
  empty = "No records match this view.",
  rowKey = "_id",
}) {
  if (!rows?.length)
    return (
      <Empty
        title={empty}
        text="Try another period or add your first record."
      />
    );
  return (
    <div
      className="table-wrap"
      role="region"
      aria-label="Scrollable records"
      tabIndex={0}
    >
      <table>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} scope="col">
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={row[rowKey] || i}>
              {columns.map((c) => (
                <td key={c.key}>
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
export function Modal({ title, children, onClose, wide = false }) {
  const dialog = useRef();
  const titleId = useId();
  useEffect(() => {
    dialog.current.showModal();
    return () => dialog.current?.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      className={wide ? "wide" : ""}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <header>
        <h2 id={titleId}>{title}</h2>
        <button
          className="icon-button"
          aria-label="Close dialog"
          onClick={onClose}
        >
          <X size={20} />
        </button>
      </header>
      {children}
    </dialog>
  );
}
export function PageHeader({ eyebrow, title, description, children, heading = "h1" }) {
  const Heading = heading;
  return (
    <div className="page-heading">
      <div>
        <div className="eyebrow">{eyebrow}</div>
        <Heading>{title}</Heading>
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
