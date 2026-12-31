import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  BadgeCheck,
  Boxes,
  CalendarDays,
  ChevronDown,
  CircleCheck,
  CirclePlus,
  CircleX,
  Copy,
  ExternalLink,
  Globe,
  Hourglass,
  MapPin,
  MapPinned,
  MessageCircle,
  Phone,
  PhoneCall,
  PhoneForwarded,
  PhoneMissed,
  PhoneOff,
  RefreshCw,
  Search,
  Settings2,
  ShoppingBag,
  Truck,
  TriangleAlert,
  Undo2,
  X,
} from "lucide-react";
import { api, date, human, money, params, useApi, useDebounced } from "../api";
import { ErrorBox, Loading, Modal, Pagination } from "../components";
import { TrackingLinkDialog } from "../modules/customerTracking/TrackingLink";
import { P, can, useUser } from "../access";
import {
  CONFIRMATION_LABELS,
  CONTACT_OUTCOMES,
  SELF_CONFIRMATION,
} from "../../../shared/confirmation.js";
import "./auto-orders.css";

// Visual identity of each confirmation status (Reference Image 02).
export const STATUS_STYLE = {
  NEW: { icon: CirclePlus, tone: "indigo" },
  NO_ANSWER: { icon: PhoneMissed, tone: "amber" },
  CALLBACK: { icon: PhoneForwarded, tone: "sky" },
  UNREACHABLE: { icon: PhoneOff, tone: "slate" },
  WRONG_NUMBER: { icon: TriangleAlert, tone: "orange" },
  CONFIRMED: { icon: CircleCheck, tone: "green" },
  CANCELLED: { icon: CircleX, tone: "red" },
  DUPLICATE: { icon: Copy, tone: "violet" },
  SELF_CONFIRMATION: { icon: Hourglass, tone: "teal" },
  SELF_CONFIRMED: { icon: BadgeCheck, tone: "teal" },
};
const MENU = ["NEW", ...CONTACT_OUTCOMES, "CONFIRMED", "CANCELLED", "DUPLICATE", ...SELF_CONFIRMATION];
const PERIODS = [
  ["all", "All"],
  ["today", "Today"],
  ["yesterday", "Yesterday"],
  ["week", "This week"],
];
const MORE_PERIODS = [
  ["month", "This month"],
  ["custom", "Custom period"],
];
const QUEUES = [
  ["pending", "Awaiting confirmation"],
  ["closed", "Confirmed & closed"],
  ["all", "All automated orders"],
];
const EXECUTION_TONE = {
  NEW: "slate",
  CONFIRMED: "indigo",
  PREPARING: "amber",
  READY_TO_SHIP: "violet",
  SHIPPED: "sky",
  OUT_FOR_DELIVERY: "sky",
  DELIVERED: "green",
  FAILED_DELIVERY: "orange",
  RETURNING: "orange",
  RETURNED: "red",
  CANCELLED: "red",
};
const SHOPIFY_LABEL = {
  SYNCED: "Linked",
  PENDING: "Pending",
  IN_PROGRESS: "Syncing",
  FAILED: "Failed",
  NOT_MAPPED: "Not mapped",
  NOT_CONFIGURED: "Not configured",
};
const percent = (value) => (value == null ? "—" : `${value}%`);
const waLink = (phone) => `https://wa.me/${String(phone || "").replace(/\D/g, "")}`;

function freshness(at, now) {
  if (!at) return "";
  const seconds = Math.max(0, Math.round((now - new Date(at)) / 1000));
  if (seconds < 20) return "just now";
  if (seconds < 60) return `${seconds}s ago`;
  return `${Math.round(seconds / 60)} min ago`;
}

export function StatusPill({ status, onClick, open, disabled, ...props }) {
  const style = STATUS_STYLE[status] || STATUS_STYLE.NEW;
  const Icon = style.icon;
  const Tag = onClick ? "button" : "span";
  return (
    <Tag
      type={onClick ? "button" : undefined}
      className={`ao-pill ao-${style.tone}`}
      onClick={onClick}
      disabled={disabled}
      aria-expanded={onClick ? open : undefined}
      aria-haspopup={onClick ? "listbox" : undefined}
      {...props}
    >
      <Icon size={13} aria-hidden="true" />
      {CONFIRMATION_LABELS[status] || human(status)}
      {onClick && <ChevronDown size={13} aria-hidden="true" className="ao-caret" />}
    </Tag>
  );
}

// Compact status pill with a floating, keyboard-accessible menu.
function StatusDropdown({ order, permissions, onChoose }) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [place, setPlace] = useState(null);
  const root = useRef(null);
  const listId = useId();
  const status = order.confirmation?.status || "NEW";
  const allowed = (s) => {
    if (s === status || SELF_CONFIRMATION.includes(s) || s === "NEW") return false;
    if (CONTACT_OUTCOMES.includes(s)) return permissions.outcome;
    return permissions.confirm;
  };
  const editable = order.confirmationHold && MENU.some(allowed);
  useEffect(() => {
    if (!open) return;
    const close = (event) => !root.current?.contains(event.target) && setOpen(false);
    // The menu is fixed-positioned so the table's scroll container never clips it.
    const dismiss = () => setOpen(false);
    document.addEventListener("mousedown", close);
    window.addEventListener("resize", dismiss);
    window.addEventListener("scroll", dismiss, true);
    return () => {
      document.removeEventListener("mousedown", close);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("scroll", dismiss, true);
    };
  }, [open]);
  useEffect(() => {
    if (open) root.current?.querySelectorAll("[role=option]")[active]?.focus();
  }, [open, active]);
  if (!editable) return <StatusPill status={status} />;
  const choose = (s) => {
    if (!allowed(s)) return;
    setOpen(false);
    onChoose(order, s);
  };
  const keyDown = (event) => {
    if (event.key === "Escape") {
      setOpen(false);
      root.current?.querySelector(".ao-pill")?.focus();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) return setOpen(true);
      setActive((i) => (i + (event.key === "ArrowDown" ? 1 : MENU.length - 1)) % MENU.length);
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      setActive(event.key === "Home" ? 0 : MENU.length - 1);
    }
  };
  return (
    <div className="ao-dropdown" ref={root} onKeyDown={keyDown}>
      <StatusPill
        status={status}
        open={open}
        aria-controls={listId}
        aria-label={`Confirmation status: ${CONFIRMATION_LABELS[status]}. Change status`}
        onClick={(event) => {
          event.stopPropagation();
          setActive(Math.max(0, MENU.indexOf(status)));
          const rect = root.current.getBoundingClientRect();
          const height = MENU.length * 34 + 14;
          const below = window.innerHeight - rect.bottom - 8 >= height;
          setPlace({
            left: Math.min(rect.left, window.innerWidth - 216),
            ...(below ? { top: rect.bottom + 6 } : { top: "auto", bottom: window.innerHeight - rect.top + 6 }),
          });
          setOpen((v) => !v);
        }}
      />
      {open && (
        <ul className="ao-menu" role="listbox" id={listId} aria-label="Confirmation status" style={{ position: "fixed", ...place }}>
          {MENU.map((s) => {
            const { icon: Icon, tone } = STATUS_STYLE[s];
            const enabled = allowed(s);
            return (
              <li
                key={s}
                role="option"
                tabIndex={-1}
                aria-selected={s === status}
                aria-disabled={!enabled}
                className={`ao-option ao-${tone} ${s === status ? "selected" : ""}`}
                title={SELF_CONFIRMATION.includes(s) ? "Requires a verified customer self-confirmation flow (not available yet)." : undefined}
                onClick={(event) => {
                  event.stopPropagation();
                  choose(s);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    choose(s);
                  }
                }}
              >
                <span className="ao-option-icon"><Icon size={14} aria-hidden="true" /></span>
                {CONFIRMATION_LABELS[s]}
                {s === status && <CircleCheck size={14} className="ao-check" aria-hidden="true" />}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function StatCard({ icon: Icon, tone, label, value, caption, children }) {
  return (
    <div className="ao-stat">
      <div className="ao-stat-head">
        <span className={`ao-stat-icon ao-${tone}`}><Icon size={16} aria-hidden="true" /></span>
        <span className="ao-stat-label">{label}</span>
      </div>
      {children || (
        <>
          <strong className="ao-stat-value">{value}</strong>
          <small>{caption}</small>
        </>
      )}
    </div>
  );
}

function MetaCard({ meta, canSettings }) {
  const states = {
    NOT_CONNECTED: ["Not connected", "Connect a Marketing API token"],
    NO_AD_ACCOUNT: ["Ad account missing", "Add the ad account to a profile"],
    UNAVAILABLE: ["Data unavailable", "Meta did not return spend"],
    CURRENCY_MISMATCH: ["Currency mismatch", "Ad account is not billed in DZD"],
    HIDDEN: ["—", "Meta access required"],
  };
  return (
    <StatCard icon={Globe} tone="blue" label="ROAS">
      {meta?.state === "OK" ? (
        <>
          <strong className="ao-stat-value">{meta.roas == null ? "—" : `${meta.roas}×`}</strong>
          <small>Spend {money(meta.spend)} · on confirmed value</small>
        </>
      ) : (
        <>
          <strong className="ao-stat-value ao-muted-value">{states[meta?.state]?.[0] || "Synchronizing…"}</strong>
          {canSettings && meta?.state !== "HIDDEN" ? (
            <Link className="ao-link" to="/settings/integrations?tab=meta">{states[meta?.state]?.[1] || "Open Meta settings"}</Link>
          ) : (
            <small>{states[meta?.state]?.[1] || ""}</small>
          )}
        </>
      )}
    </StatCard>
  );
}

function Filter({ label, value, onChange, options, icon: Icon }) {
  return (
    <label className={`ao-filter ${value ? "active" : ""}`}>
      {Icon && <Icon size={14} aria-hidden="true" />}
      <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{label}</option>
        {options.map(([v, text]) => (
          <option key={v} value={v}>{text}</option>
        ))}
      </select>
      <ChevronDown size={14} aria-hidden="true" />
    </label>
  );
}

const emptyFilters = { search: "", landingPageId: "", product: "", confirmation: "", assignee: "", status: "", shopify: "", campaign: "" };

export function AutoOrders() {
  const user = useUser();
  const permissions = {
    outcome: can(user, P.autoOrders.outcome),
    confirm: can(user, P.autoOrders.confirm),
    assign: can(user, P.autoOrders.assign),
  };
  const canSettings = [P.meta.manage, P.landingPages.manage, P.meta.view].some((p) => can(user, p));
  const [period, setPeriod] = useState({ period: "today", start: "", end: "" });
  const [moreOpen, setMoreOpen] = useState(false);
  const [queue, setQueue] = useState("pending");
  const [filters, setFilters] = useState(emptyFilters);
  const [page, setPage] = useState(1);
  const [action, setAction] = useState(null);
  const [openId, setOpenId] = useState(null);
  const [now, setNow] = useState(() => Date.now());
  const search = useDebounced(filters.search);
  const periodQuery = period.period === "custom" && !(period.start && period.end) ? { period: "all" } : period;
  const query = params({ ...periodQuery, ...filters, search, queue, page, limit: 25 });
  const list = useApi("/auto-orders?" + query);
  const stats = useApi("/auto-orders/stats?" + params({ ...periodQuery, landingPageId: filters.landingPageId }));
  const options = useApi("/auto-orders/options");
  const reload = () => {
    list.reload();
    stats.reload();
  };
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15000);
    const refresh = setInterval(() => !document.hidden && reload(), 60000);
    return () => {
      clearInterval(timer);
      clearInterval(refresh);
    };
  }, []);
  const change = (key, value) => {
    setFilters((f) => ({ ...f, [key]: value }));
    setPage(1);
  };
  const s = stats.data;
  const products = useMemo(() => {
    const pages = options.data?.pages || [];
    const chosen = filters.landingPageId ? pages.filter((p) => p._id === filters.landingPageId) : pages;
    return [...new Map(chosen.flatMap((p) => p.products).map((p) => [p.key, p.label || p.key])).entries()];
  }, [options.data, filters.landingPageId]);
  const active = Object.values(filters).some(Boolean);
  const rows = list.data?.items || [];
  const refreshedAt = list.data?.refreshedAt;

  async function choose(order, status) {
    if (["CONFIRMED", "CANCELLED", "DUPLICATE", "CALLBACK"].includes(status)) return setAction({ order, status });
    try {
      await api(`/auto-orders/${order._id}/outcome`, { method: "POST", body: { status, revision: order.revision } });
      reload();
    } catch (error) {
      setAction({ order, status, error: error.message });
    }
  }

  return (
    <div className="ao-page">
      <header className="ao-header">
        <div className="ao-title">
          <PhoneCall size={22} aria-hidden="true" />
          <h1>Orders (auto)</h1>
          {refreshedAt && (
            <span className="ao-fresh" aria-live="polite">
              <i aria-hidden="true" />
              {list.loading ? "updating…" : freshness(refreshedAt, now)}
            </span>
          )}
        </div>
        <div className="ao-header-actions">
          <div className="ao-segment" role="group" aria-label="Period">
            {PERIODS.map(([key, label]) => (
              <button key={key} type="button" className={period.period === key ? "active" : ""} aria-pressed={period.period === key}
                onClick={() => { setPeriod({ period: key, start: "", end: "" }); setPage(1); }}>
                {label}
              </button>
            ))}
          </div>
          <div className="ao-more">
            <button type="button" className={`ao-ghost ${MORE_PERIODS.some(([k]) => k === period.period) ? "active" : ""}`}
              aria-expanded={moreOpen} onClick={() => setMoreOpen((v) => !v)}>
              <CalendarDays size={15} aria-hidden="true" />
              {MORE_PERIODS.find(([k]) => k === period.period)?.[1] || "More"}
              <ChevronDown size={14} aria-hidden="true" />
            </button>
            {moreOpen && (
              <div className="ao-popover">
                {MORE_PERIODS.map(([key, label]) => (
                  <button key={key} type="button" className={period.period === key ? "selected" : ""}
                    onClick={() => { setPeriod((p) => ({ ...p, period: key })); if (key !== "custom") setMoreOpen(false); setPage(1); }}>
                    {label}
                  </button>
                ))}
                {period.period === "custom" && (
                  <div className="ao-custom">
                    <input type="date" aria-label="Start date" value={period.start} onChange={(e) => setPeriod((p) => ({ ...p, start: e.target.value }))} />
                    <input type="date" aria-label="End date" value={period.end} onChange={(e) => setPeriod((p) => ({ ...p, end: e.target.value }))} />
                  </div>
                )}
              </div>
            )}
          </div>
          <button type="button" className="ao-ghost ao-icon-button" onClick={reload} aria-label="Refresh" title="Refresh">
            <RefreshCw size={15} className={list.loading ? "ao-spin" : ""} aria-hidden="true" />
          </button>
          {canSettings && (
            <Link className="ao-outline" to="/settings/integrations?tab=meta">
              <Settings2 size={15} aria-hidden="true" />
              Landing pages
            </Link>
          )}
        </div>
      </header>

      <ErrorBox error={stats.error} />
      <section className="ao-stats" aria-label="Automated order statistics">
        <StatCard icon={Boxes} tone="blue" label="Total orders" value={s?.received ?? "—"} caption={`${s?.today ?? 0} today`} />
        <StatCard icon={CircleCheck} tone="green" label="Confirmed" value={s?.confirmed ?? "—"} caption={`${percent(s?.confirmationRate)} rate`} />
        <StatCard icon={CircleX} tone="red" label="Cancelled" value={s?.cancelled ?? "—"} caption={percent(s?.cancellationRate)} />
        <StatCard icon={TriangleAlert} tone="orange" label="Failed delivery" value={s?.failedDelivery ?? "—"} caption={`${percent(s?.failedDeliveryRate)} of ${s?.shippedCohort ?? 0} shipped`} />
        <StatCard icon={CircleCheck} tone="green" label="Delivery rate" value={percent(s?.deliverySuccessRate)} caption={`of ${s?.settledCohort ?? 0} delivered or returned`} />
        <StatCard icon={Truck} tone="teal" label="Delivered (period)" value={s?.deliveredInPeriod ?? "—"} caption="by delivery date" />
        <MetaCard meta={s?.meta} canSettings={canSettings} />
      </section>

      <div className="ao-queues" role="group" aria-label="Queue">
        {QUEUES.map(([key, label]) => (
          <button key={key} type="button" className={queue === key ? "active" : ""} aria-pressed={queue === key}
            onClick={() => { setQueue(key); setPage(1); }}>
            {label}
            {key === "pending" && s ? <span className="ao-count">{s.pending}</span> : null}
          </button>
        ))}
      </div>

      <section className="ao-toolbar" aria-label="Filters">
        <label className="ao-search">
          <Search size={15} aria-hidden="true" />
          <input type="search" placeholder="Order, customer, phone or Shopify ID" value={filters.search}
            onChange={(e) => change("search", e.target.value)} aria-label="Search automated orders" />
        </label>
        <Filter label="All landing pages" icon={Globe} value={filters.landingPageId} onChange={(v) => change("landingPageId", v)}
          options={(options.data?.pages || []).map((p) => [p._id, p.name])} />
        <Filter label="All products" icon={ShoppingBag} value={filters.product} onChange={(v) => change("product", v)} options={products} />
        <Filter label="All statuses" icon={PhoneCall} value={filters.confirmation} onChange={(v) => change("confirmation", v)}
          options={MENU.map((k) => [k, CONFIRMATION_LABELS[k]])} />
        <Filter label="All agents" value={filters.assignee} onChange={(v) => change("assignee", v)}
          options={[["none", "Unassigned"], ...(options.data?.employees || []).map((e) => [e._id, e.name])]} />
        <Filter label="All delivery" icon={Truck} value={filters.status} onChange={(v) => change("status", v)}
          options={Object.keys(EXECUTION_TONE).map((k) => [k, human(k)])} />
        <Filter label="Shopify: all" value={filters.shopify} onChange={(v) => change("shopify", v)} options={Object.entries(SHOPIFY_LABEL)} />
        {options.data?.campaigns?.length ? (
          <Filter label="All campaigns" value={filters.campaign} onChange={(v) => change("campaign", v)}
            options={options.data.campaigns.map((c) => [c, c])} />
        ) : null}
        {active && (
          <button type="button" className="ao-clear" onClick={() => { setFilters(emptyFilters); setPage(1); }}>
            <X size={14} aria-hidden="true" /> Clear
          </button>
        )}
      </section>

      <ErrorBox error={list.error} />
      <section className="ao-table-wrap" aria-busy={list.loading}>
        {!list.data && list.loading ? (
          <Loading />
        ) : rows.length ? (
          <table className="ao-table">
            <thead>
              <tr>
                <th scope="col">Order</th>
                <th scope="col">Date</th>
                <th scope="col">Agent</th>
                <th scope="col">Follow-up</th>
                <th scope="col">Client</th>
                <th scope="col">Status</th>
                <th scope="col">Execution</th>
                <th scope="col" className="num">Total</th>
                <th scope="col"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((order) => (
                <tr key={order._id} onClick={() => setOpenId(order._id)}>
                  <td>
                    <div className="ao-order">
                      <span className="ao-thumb" aria-hidden="true">
                        <ShoppingBag size={16} />
                      </span>
                      <button type="button" className="ao-number" onClick={(e) => { e.stopPropagation(); setOpenId(order._id); }}>
                        #{order.orderNumber.replace(/^ORD-\d{4}-0*/, "")}
                      </button>
                      <span className={`ao-shopify ${order.shopify?.status === "SYNCED" ? "on" : ""}`}
                        title={`Shopify: ${order.shopify?.orderName || SHOPIFY_LABEL[order.shopify?.status] || "—"}`}>
                        <ShoppingBag size={12} aria-hidden="true" />
                        <span className="sr-only">Shopify {SHOPIFY_LABEL[order.shopify?.status]}</span>
                      </span>
                    </div>
                  </td>
                  <td className="ao-date">{date(order.createdAt, true)}</td>
                  <td className="ao-agent">{order.confirmation?.assignee?.name || "—"}</td>
                  <td className="ao-follow">
                    {order.confirmation?.attempts ? `${order.confirmation.attempts}×` : "—"}
                    {order.confirmation?.callbackAt && order.confirmation.status === "CALLBACK" && (
                      <small>{date(order.confirmation.callbackAt, true)}</small>
                    )}
                  </td>
                  <td>
                    <div className="ao-client">
                      <a className="ao-wa" href={waLink(order.customer?.normalizedPhone)} target="_blank" rel="noreferrer"
                        onClick={(e) => e.stopPropagation()} aria-label={`WhatsApp ${order.customer?.name}`}>
                        <MessageCircle size={15} aria-hidden="true" />
                      </a>
                      <span className="ao-client-name">{order.customer?.name}</span>
                      {order.samePhoneOrders > 0 && (
                        <span className="ao-warn" title={`${order.samePhoneOrders} other order(s) with this phone number`}>
                          <TriangleAlert size={12} aria-hidden="true" />
                          <span className="sr-only">Possible duplicate</span>
                        </span>
                      )}
                      <span className="ao-place"><MapPin size={12} aria-hidden="true" />{order.location?.commune}</span>
                    </div>
                  </td>
                  <td onClick={(e) => e.stopPropagation()}>
                    <StatusDropdown order={order} permissions={permissions} onChoose={choose} />
                  </td>
                  <td>
                    <span className={`ao-exec ao-${order.confirmationHold && order.status === "NEW" ? "slate" : EXECUTION_TONE[order.status]}`}>
                      <i aria-hidden="true" />
                      {order.confirmationHold && order.status === "NEW" ? "Not released" : human(order.status)}
                    </span>
                  </td>
                  <td className="num">{money(order.totalOrderValue)}</td>
                  <td>
                    <div className="ao-row-actions">
                      <a href={`tel:${order.customer?.phoneA}`} onClick={(e) => e.stopPropagation()} aria-label={`Call ${order.customer?.name}`} title="Call">
                        <Phone size={14} aria-hidden="true" />
                      </a>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="ao-empty">
            <PhoneCall size={22} aria-hidden="true" />
            <strong>{active || queue !== "all" ? "No automated orders match this view" : "No automated orders yet"}</strong>
            <span>
              {queue === "pending" ? "Every received order has a final outcome for this period." : "Orders from connected landing pages appear here automatically."}
            </span>
          </div>
        )}
      </section>
      {list.data?.total > list.data?.limit && (
        <Pagination page={list.data.page} limit={list.data.limit} total={list.data.total} onChange={setPage} />
      )}

      {action && (
        <OutcomeDialog action={action} onClose={() => setAction(null)} onDone={() => { setAction(null); reload(); }} />
      )}
      {openId && (
        <AutoOrderDetails id={openId} permissions={permissions} employees={options.data?.employees || []}
          onClose={() => setOpenId(null)} onChanged={reload} onChoose={choose} />
      )}
    </div>
  );
}

// Confirmed, cancelled, duplicate and callback need a deliberate step.
function OutcomeDialog({ action, onClose, onDone }) {
  const { order, status } = action;
  const [attested, setAttested] = useState(false);
  const [note, setNote] = useState("");
  const [duplicateOf, setDuplicateOf] = useState("");
  const [callbackAt, setCallbackAt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(action.error || "");
  const titles = {
    CONFIRMED: "Confirm by phone",
    CANCELLED: "Cancel order",
    DUPLICATE: "Mark as duplicate",
    CALLBACK: "Schedule a callback",
  };
  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      if (status === "CONFIRMED")
        await api(`/auto-orders/${order._id}/confirm`, { method: "POST", body: { attested: true, note, revision: order.revision } });
      else
        await api(`/auto-orders/${order._id}/outcome`, {
          method: "POST",
          body: {
            status,
            note,
            revision: order.revision,
            ...(duplicateOf ? { duplicateOf } : {}),
            ...(callbackAt ? { callbackAt: new Date(callbackAt).toISOString() } : {}),
          },
        });
      onDone();
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }
  if (!titles[status])
    return (
      <Modal title="Status not saved" onClose={onClose}>
        <div className="modal-body"><ErrorBox error={error} /></div>
      </Modal>
    );
  return (
    <Modal title={`${titles[status]} · #${order.orderNumber}`} onClose={onClose}>
      <form className="modal-body ao-dialog" onSubmit={submit}>
        <p className="ao-dialog-lead">
          <StatusPill status={status} /> {order.customer?.name} · {money(order.totalOrderValue)}
        </p>
        {status === "CONFIRMED" && (
          <>
            <label className="ao-attest">
              <input type="checkbox" checked={attested} onChange={(e) => setAttested(e.target.checked)} required />
              <span>I contacted the customer by phone and the customer confirmed this order.</span>
            </label>
            <p className="muted">
              The order moves to the operational Orders section with the same reference, and one Purchase event is queued for Meta.
              Shopify payment status stays pending: confirmation is not payment.
            </p>
          </>
        )}
        {status === "CANCELLED" && <p className="muted">The order is closed without entering production. No Purchase is sent.</p>}
        {status === "DUPLICATE" && (
          <label className="field">
            <span>Original order number (optional)</span>
            <input value={duplicateOf} onChange={(e) => setDuplicateOf(e.target.value)} placeholder="ORD-2026-001290" />
          </label>
        )}
        {status === "CALLBACK" && (
          <label className="field">
            <span>Call back at (optional)</span>
            <input type="datetime-local" value={callbackAt} onChange={(e) => setCallbackAt(e.target.value)} />
          </label>
        )}
        <label className="field">
          <span>Note (optional)</span>
          <textarea rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <ErrorBox error={error} />
        <div className="modal-actions">
          <button type="button" onClick={onClose}>Back</button>
          <button className={status === "CANCELLED" ? "danger" : "primary"} disabled={busy || (status === "CONFIRMED" && !attested)}>
            {busy ? "Saving…" : titles[status]}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function Section({ title, children }) {
  return (
    <section className="ao-section">
      <h3>{title}</h3>
      {children}
    </section>
  );
}
const Row = ({ label, children }) => (
  <div className="ao-row"><span>{label}</span><strong>{children ?? "—"}</strong></div>
);

function AutoOrderDetails({ id, permissions, employees, onClose, onChanged, onChoose }) {
  const detail = useApi(`/auto-orders/${id}`);
  const [error, setError] = useState("");
  const [sharing, setSharing] = useState(false);
  const order = detail.data;
  async function assign(assigneeId) {
    setError("");
    try {
      await api(`/auto-orders/${id}/assign`, { method: "POST", body: { assigneeId: assigneeId || null, revision: order.revision } });
      detail.reload();
      onChanged();
    } catch (e) {
      setError(e.message);
    }
  }
  async function retryShopify() {
    setError("");
    try {
      await api(`/auto-orders/${id}/shopify/retry`, { method: "POST" });
      detail.reload();
    } catch (e) {
      setError(e.message);
    }
  }
  const c = order?.confirmation || {};
  const a = order?.acquisition || {};
  return (
    <Modal title={order ? `Order #${order.orderNumber}` : "Automated order"} onClose={onClose} wide>
      <div className="modal-body ao-details">
        {!order ? (
          detail.error ? <ErrorBox error={detail.error} /> : <Loading />
        ) : (
          <>
            <div className="ao-details-head">
              {order.confirmationHold ? (
                <StatusDropdown order={order} permissions={permissions} onChoose={(o, s) => { onClose(); onChoose(o, s); }} />
              ) : (
                <StatusPill status={c.status} />
              )}
              <span className={`ao-exec ao-${EXECUTION_TONE[order.status]}`}><i aria-hidden="true" />{order.confirmationHold && order.status === "NEW" ? "Not released" : human(order.status)}</span>
              <span className="ao-spacer" />
              <a className="ao-ghost" href={`tel:${order.customer.phoneA}`}><Phone size={14} aria-hidden="true" /> Call</a>
              <a className="ao-ghost" href={waLink(order.customer.normalizedPhone)} target="_blank" rel="noreferrer"><MessageCircle size={14} aria-hidden="true" /> WhatsApp</a>
              <button type="button" className="ao-ghost" onClick={() => setSharing(true)}><MapPinned size={14} aria-hidden="true" /> Tracking link</button>
              {!order.confirmationHold && order.status !== "CANCELLED" && (
                <Link className="ao-outline" to={`/commercial/orders/${order._id}`}><ExternalLink size={14} aria-hidden="true" /> Operational order</Link>
              )}
            </div>
            <ErrorBox error={error} />
            {sharing && <TrackingLinkDialog orderId={order._id} onClose={() => setSharing(false)} />}
            <div className="ao-details-grid">
              <Section title="Customer">
                <Row label="Name">{order.customer.name}</Row>
                <Row label="Phone">{order.customer.phoneA}</Row>
                {order.location && <Row label="Location">{`${order.location.commune}, ${order.location.wilayaName}`}</Row>}
                <Row label="Delivery">{!order.delivery?.type ? "Not shipped" : order.delivery.type === "HOME" ? "Home" : "Stop desk"}</Row>
                {order.note && <Row label="Note">{order.note}</Row>}
              </Section>
              <Section title="Products & value">
                {order.items.map((item) => (
                  <Row key={item.catalogItemId + item.specifications} label={`${item.name} × ${item.quantity}`}>
                    {item.specifications ? `${item.specifications} · ` : ""}{money(item.subtotal)}
                  </Row>
                ))}
                <Row label="Delivery charge">{money(order.deliveryCharged)}</Row>
                <Row label="Total (COD)">{money(order.totalOrderValue)}</Row>
                {c.verifiedValue != null && <Row label="Verified at confirmation">{money(c.verifiedValue)}</Row>}
              </Section>
              <Section title="Confirmation">
                <Row label="Attempts">{c.attempts || 0}</Row>
                {c.confirmedAt && <Row label="Confirmed by phone">{`${c.confirmedBy?.name} · ${date(c.confirmedAt, true)} · ${c.confirmedVia}`}</Row>}
                {c.duplicateOfNumber && <Row label="Duplicate of">{c.duplicateOfNumber}</Row>}
                <div className="ao-row">
                  <span>Assigned to</span>
                  {permissions.assign ? (
                    <select value={c.assignee?.userId || ""} onChange={(e) => assign(e.target.value)} aria-label="Assign confirmation employee">
                      <option value="">Unassigned</option>
                      {employees.map((e) => <option key={e._id} value={e._id}>{e.name}</option>)}
                    </select>
                  ) : (
                    <strong>{c.assignee?.name || "—"}</strong>
                  )}
                </div>
                <ol className="ao-history">
                  {[...(c.history || [])].reverse().map((h, i) => (
                    <li key={i}>
                      <StatusPill status={h.status} />
                      <span>{h.actor?.name || "System"} · {date(h.at, true)}{h.via === "TELEGRAM" ? " · Telegram" : ""}</span>
                      {h.note && <em>{h.note}</em>}
                    </li>
                  ))}
                </ol>
              </Section>
              <Section title="Landing page & attribution">
                <Row label="Landing page">{a.landingPageName}{a.landingVersion ? ` · ${a.landingVersion}` : ""}</Row>
                <Row label="Marketing consent">{a.consent ? "Granted" : "Not granted"}</Row>
                {a.consent && ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "campaign_id", "adset_id", "ad_id", "placement", "lp_variant"].map((k) =>
                  a.attribution?.[k] ? <Row key={k} label={k}>{a.attribution[k]}</Row> : null)}
                {a.tracking && <Row label="Meta dataset">{`${a.tracking.profileName} · ${a.tracking.datasetId}`}</Row>}
              </Section>
              <Section title="Shopify">
                <Row label="Status">{SHOPIFY_LABEL[order.shopify?.status]}</Row>
                <Row label="Shopify order">{order.shopify?.orderName ? `${order.shopify.orderName} · ID ${order.shopify.orderId}` : null}</Row>
                <Row label="Financial status">{order.shopify?.financialStatus ? human(order.shopify.financialStatus) : null}</Row>
                <Row label="Last synchronized">{order.shopify?.lastSyncedAt ? date(order.shopify.lastSyncedAt, true) : null}</Row>
                {order.shopify?.lastError && <p className="ao-error-text">{order.shopify.lastError}</p>}
                {order.permissions?.retryShopify && ["FAILED", "NOT_MAPPED", "NOT_CONFIGURED"].includes(order.shopify?.status) && (
                  <button type="button" className="ao-ghost" onClick={retryShopify}><Undo2 size={14} aria-hidden="true" /> Retry Shopify</button>
                )}
              </Section>
              <Section title="Notifications & Meta">
                {order.notifications?.map((n) => (
                  <Row key={n._id} label="Telegram">{`${human(n.status)}${n.deliveries?.length ? ` · ${n.deliveries.map((d) => d.destinationName).join(", ")}` : ""}${n.skipReason ? ` · ${human(n.skipReason)}` : ""}`}</Row>
                ))}
                {!order.notifications?.length && <Row label="Telegram">Not sent (Telegram disabled)</Row>}
                {order.metaEvents === undefined ? (
                  <Row label="Meta">Requires Meta access</Row>
                ) : order.metaEvents.length ? (
                  order.metaEvents.map((e) => (
                    <Row key={e._id} label={e.eventName}>
                      {`${human(e.state)}${e.suppressedReason ? ` · ${human(e.suppressedReason)}` : ""}${e.acceptedAt ? ` · accepted ${date(e.acceptedAt, true)}` : ""}`}
                    </Row>
                  ))
                ) : (
                  <Row label="Meta">No event yet (Purchase is queued only at telephone confirmation)</Row>
                )}
              </Section>
            </div>
            <Section title="History">
              <ol className="ao-timeline">
                {order.timeline.map((e) => (
                  <li key={e._id}><span>{date(e.createdAt, true)}</span><strong>{e.message}</strong><em>{e.actor?.name || ""}</em></li>
                ))}
              </ol>
            </Section>
          </>
        )}
      </div>
    </Modal>
  );
}
