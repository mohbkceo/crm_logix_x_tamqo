import { lazy, Suspense, useRef, useState } from "react";
import { OrderWorkflowPanel } from "../modules/organization/Workflows";
import { businessLabels } from "../app/providers/BusinessContext";
import {
  Link,
  useNavigate,
  useLocation,
  useParams,
  useSearchParams,
} from "react-router-dom";
import {
  Plus,
  Search,
  SlidersHorizontal,
  ArrowLeft,
  Package,
  MapPin,
  MapPinned,
  User,
  Truck,
  CreditCard,
  Check,
  RefreshCw,
  ExternalLink,
  Trash2,
  Save,
  History,
  AlertCircle,
} from "lucide-react";
import {
  api,
  useApi,
  useConfig,
  params,
  money,
  human,
  date,
  dateInput,
  useDebounced,
} from "../api";
import {
  PageHeader,
  Panel,
  DataTable,
  Pagination,
  Loading,
  ErrorBox,
  Field,
  Badge,
  PeriodFilter,
  Modal,
  ShippingError,
  ActionMenu,
  ColumnPicker,
  Skeleton,
  useColumnPreferences,
  useToast,
} from "../components";
import { TrackingLinkDialog } from "../modules/customerTracking/TrackingLink";
import { P, Can, useUser, can, hasBusinessAccess } from "../access";
import { MediaGallery } from "../MediaGallery";
import { useBusiness } from "../app/providers/BusinessContext";
const TrackingControls = lazy(() => import("./Tracking").then(({ Tracking }) => ({ default: Tracking })));

const statuses = [
  "NEW",
  "CONFIRMED",
  "PREPARING",
  "READY_TO_SHIP",
  "SHIPPED",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "FAILED_DELIVERY",
  "RETURNING",
  "RETURNED",
  "CANCELLED",
];
const listViews = [["", "All Orders"], ["NEW", "Awaiting Confirmation"], ["ACTIVE", "Active"], ["COMPLETED", "Completed"], ["CANCELLED", "Cancelled"]];
const subscriptionViews = [["ALL", "All Subscriptions"], ["PENDING", "Pending Activation"], ["ACTIVATED", "Activated"], ["RENEWALS", "Recorded Renewals"]];
export function Orders({ subscriptions = false, work = false }) {
  const employees = useApi("/employees");
  const user = useUser();
  const { business } = useBusiness();
  const location = useLocation();
  const { data: config } = useConfig(),
    [searchParams] = useSearchParams(),
    [filters, setFilters] = useState(() => location.state?.listContext === business && location.state?.listFilters ? location.state.listFilters : ({
      search: searchParams.get("search")?.slice(0, 200) || "",
      status: statuses.includes(searchParams.get("status")) ? searchParams.get("status") : "",
      subscription: subscriptionViews.some(([key]) => key === searchParams.get("subscription")) ? searchParams.get("subscription") : "ALL",
      page: 1,
    })),
    [advanced, setAdvanced] = useState(false),
    [selected, setSelected] = useState([]),
    [confirming, setConfirming] = useState(false),
    [batchBusy, setBatchBusy] = useState(false),
    [batchResult, setBatchResult] = useState(null);
  const confirmingBatch = useRef(false);
  const navigate = useNavigate();
  const search = useDebounced(filters.search);
  const result = useApi("/orders?" + params({
    ...filters, search, context: business, work: work || "",
    subscription: subscriptions ? filters.subscription : "",
  }));
  const change = (key, value) =>
    setFilters((f) => ({ ...f, [key]: value, page: 1 }));
  const canConfirm = !subscriptions && can(user, P.orders.confirm);
  const rows = result.data?.items || [];
  const eligible = canConfirm ? rows.filter((order) => order.status === "NEW") : [];
  const selection = eligible.filter((order) => selected.includes(order._id));
  // Column visibility is remembered per user; the order and selection
  // columns always stay visible.
  const columnPrefs = useColumnPreferences(
    `erp.orders.columns.${user._id}${subscriptions ? ".subscriptions" : ""}`,
    [],
    ["tracking", "source"],
  );
  function selectOrder(id, checked) {
    setSelected((current) => checked ? [...new Set([...current, id])] : current.filter((entry) => entry !== id));
  }
  async function confirmBatch() {
    if (!selection.length || confirmingBatch.current) return;
    confirmingBatch.current = true;
    setBatchBusy(true);
    setBatchResult(null);
    const failed = [];
    let confirmed = 0;
    try {
      for (const order of selection) {
        try {
          await api(`/orders/${order._id}/confirm`, { method: "POST" });
          confirmed++;
        } catch (error) {
          failed.push(`${order.orderNumber}: ${error.message}`);
        }
      }
      setBatchResult({ confirmed, failed });
      setSelected([]);
      setConfirming(false);
      result.reload();
    } finally {
      confirmingBatch.current = false;
      setBatchBusy(false);
    }
  }
  // Any filter besides paging narrows the list.
  const filtered = Object.entries(filters).some(
    ([key, value]) => !["page", "subscription", "start", "end"].includes(key) && value !== "" && value != null,
  ) || (subscriptions && filters.subscription !== "ALL");
  const orderState = { returnTo: location.pathname + location.search, listFilters: filters, listContext: business };
  const orderLink = (o) => `/commercial/orders/${o._id}${subscriptions ? "?tab=subscription" : ""}`;
  const allColumns = [
    ...(eligible.length ? [{
      key: "selected",
      label: <input type="checkbox" aria-label="Select visible orders awaiting confirmation"
        checked={selection.length === eligible.length}
        onChange={(event) => setSelected(event.target.checked ? eligible.map((order) => order._id) : [])} />,
      render: (order) => order.status === "NEW" ? <input type="checkbox" aria-label={`Select ${order.orderNumber}`}
        checked={selected.includes(order._id)} onChange={(event) => selectOrder(order._id, event.target.checked)} /> : null,
    }] : []),
    {
      key: "orderNumber",
      label: "Order",
      render: (o) => (
        <Link className="order-id" to={orderLink(o)} state={orderState}>
          {o.orderNumber}
        </Link>
      ),
    },
    { key: "createdAt", label: "Date", render: (o) => <span className="nowrap">{date(o.createdAt)}</span> },
    {
      key: "customer",
      label: "Customer",
      render: (o) => (
        <div className="cell-stack">
          <b>{o.customer.name}</b>
          <span>{o.customer.phoneA}</span>
        </div>
      ),
    },
    ...(business === "ALL" && !subscriptions ? [{ key: "businessType", label: "Business", render: (o) => <Badge tone="neutral">{o.businessType}</Badge> }] : []),
    { key: "status", label: "Status", render: (o) => <Badge>{o.status}</Badge> },
    { key: "payment", label: "Payment", render: (o) => <Badge tone="neutral">{o.payment.method}</Badge> },
    {
      key: "delivery",
      label: "Delivery",
      render: (o) => (
        <div className="cell-stack">
          <span style={{ color: "var(--p-text)" }}>{o.delivery?.type ? human(o.delivery.type) : "No shipping"}</span>
          {o.location?.wilayaName && <span>{o.location.wilayaName}</span>}
        </div>
      ),
    },
    {
      key: "items",
      label: "Products / plans",
      render: (o) => (
        <div className="cell-stack">
          {o.items.filter((item) => !subscriptions || item.business === "TAMQO").map((i, n) => (
            <span key={n}>
              {i.quantity} × {i.name}
            </span>
          ))}
        </div>
      ),
    },
    ...(subscriptions ? [{ key: "activation", label: "Activation", render: (o) => o.tamqoActivatedAt ? date(o.tamqoActivatedAt) : "No activation recorded" }] : []),
    { key: "totalOrderValue", label: "Total", align: "end", render: (o) => <b className="nowrap">{money(o.totalOrderValue)}</b> },
    { key: "source", label: "Source", render: (o) => o.source.name },
    { key: "placedBy", label: "Placed By", render: (o) => o.createdBy?.name || "Legacy / Unknown" },
    { key: "tracking", label: "Tracking", render: (o) => o.shipment?.tracking || "—" },
  ];
  return (
    <>
      {!work && <PageHeader title={subscriptions ? "Subscriptions" : "Orders"}
        description={subscriptions ? "Tamqo plan orders and recorded activations." : "Manage orders through confirmation, fulfillment, and delivery."}>
        <Can permission={P.orders.create}>
          <Link className="primary" to="/commercial/orders/new">
            <Plus size={16} />
            Create order
          </Link>
        </Can>
      </PageHeader>}
      <div className="panel">
        {!work && <div className="tabs erp-tabs index-tabs" role="group" aria-label={subscriptions ? "Activation status" : "Order views"}>
          {(subscriptions ? subscriptionViews : listViews).map(([key, label]) => {
            const active = subscriptions ? filters.subscription === key : (filters.view || filters.status) === key;
            return <button key={key} type="button" className={active ? "active" : ""} aria-pressed={active} onClick={() => {
              if (subscriptions) return change("subscription", key);
              const view = ["ACTIVE", "COMPLETED"].includes(key);
              setFilters((current) => ({ ...current, view: view ? key : "", status: view ? "" : key, page: 1 }));
            }}>{label}</button>;
          })}
        </div>}
        <div className="list-toolbar">
          <div className="search-input">
            <Search size={17} />
            <input
              aria-label="Search orders"
              placeholder="Search order, customer, phone or tracking…"
              value={filters.search}
              maxLength={200}
              onChange={(e) => change("search", e.target.value)}
            />
          </div>
          {business === "ALL" && !subscriptions && <select
            aria-label="Business filter"
            value={filters.business || ""}
            onChange={(e) => change("business", e.target.value)}
          >
            <option value="">All businesses</option>
            {hasBusinessAccess(user, "TAMQO") && <option value="TAMQO_ONLY">Tamqo only</option>}
            {hasBusinessAccess(user, "LOGIX") && <option value="LOGIX_ONLY">Logix only</option>}
            {hasBusinessAccess(user, "PARTNERSHIP") && <option value="PARTNERSHIP">Partnership</option>}
          </select>}
          <select
            aria-label="Order status filter"
            value={filters.status}
            onChange={(e) => setFilters((current) => ({ ...current, status: e.target.value, view: "", page: 1 }))}
          >
            <option value="">All statuses</option>
            {statuses.map((s) => (
              <option key={s} value={s}>
                {human(s)}
              </option>
            ))}
          </select>
          <select
            aria-label="Placed By"
            value={filters.employee || ""}
            onChange={(e) => change("employee", e.target.value)}
          >
            <option value="">Placed By: All employees</option>
            {employees.data?.map((u) => (
              <option key={u._id} value={u._id}>
                {u.name}
              </option>
            ))}
          </select>
          <button type="button" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>
            <SlidersHorizontal size={15} />
            More filters
          </button>
          <ColumnPicker columns={allColumns} hidden={columnPrefs.hidden} onToggle={columnPrefs.toggle} locked={["selected", "orderNumber"]} />
        </div>
        {selection.length > 0 && <div className="selection-bar">
          <span>{selection.length} selected</span>
          <button type="button" onClick={() => setSelected([])}>Clear selection</button>
          <button type="button" className="primary" disabled={result.loading || batchBusy} onClick={() => setConfirming(true)}>Confirm selected</button>
        </div>}
        {batchResult && <div className="modal-body">
          {batchResult.confirmed > 0 && <p className="success" role="status">{batchResult.confirmed} confirmed.</p>}
          <ErrorBox error={batchResult.failed.join("\n")} />
        </div>}
        {advanced && (
          <div className="filter-grid">
            <Field label="Source">
              <select
                value={filters.source || ""}
                onChange={(e) => change("source", e.target.value)}
              >
                <option value="">All sources</option>
                {config.sources.map((s) => (
                  <option key={s._id} value={s._id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Wilaya">
              <select
                value={filters.wilaya || ""}
                onChange={(e) => change("wilaya", e.target.value)}
              >
                <option value="">All Wilayas</option>
                {config.wilayas.map((s) => (
                  <option key={s._id} value={s._id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Product / plan">
              <select
                value={filters.catalog || ""}
                onChange={(e) => change("catalog", e.target.value)}
              >
                <option value="">All catalog items</option>
                {[...(business === "LOGIX" ? [] : config.plans), ...(business === "TAMQO" || subscriptions ? [] : config.products)].map((s) => (
                  <option key={s._id} value={s._id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </Field>
            {[
              ["payment", "Payment", ["COD", "ONLINE", "MIXED"]],
              ["deliveryType", "Delivery", ["HOME", "STOP_DESK"]],
            ].map(([key, label, options]) => (
              <Field label={label} key={key}>
                <select
                  value={filters[key] || ""}
                  onChange={(e) => change(key, e.target.value)}
                >
                  <option value="">All</option>
                  {options.map((o) => (
                    <option value={o} key={o}>
                      {human(o)}
                    </option>
                  ))}
                </select>
              </Field>
            ))}
            {[
              ["commune", "Commune"],
              ["phone", "Phone"],
              ["customer", "Customer"],
              ["tracking", "Tracking"],
            ].map(([key, label]) => (
              <Field label={label} key={key}>
                <input
                  value={filters[key] || ""}
                  onChange={(e) => change(key, e.target.value)}
                />
              </Field>
            ))}
            <Field label="Created date">
              <select
                value={filters.period || ""}
                onChange={(e) =>
                  setFilters({
                    ...filters,
                    period: e.target.value,
                    start: filters.start || dateInput(),
                    end: filters.end || dateInput(),
                    page: 1,
                  })
                }
              >
                <option value="">All time</option>
                <option value="today">Today</option>
                <option value="7d">Last 7 days</option>
                <option value="30d">Last 30 days</option>
                <option value="month">This month</option>
                <option value="year">This year</option>
                <option value="custom">Custom range</option>
              </select>
            </Field>
            {filters.period === "custom" && (
              <>
                <Field label="Start date">
                  <input
                    type="date"
                    value={filters.start}
                    onChange={(e) => change("start", e.target.value)}
                  />
                </Field>
                <Field label="End date">
                  <input
                    type="date"
                    value={filters.end}
                    onChange={(e) => change("end", e.target.value)}
                  />
                </Field>
              </>
            )}
            <button
              onClick={() => setFilters({ search: "", status: "", page: 1, subscription: filters.subscription })}
            >
              Clear filters
            </button>
          </div>
        )}
        <ErrorBox error={result.error} />
        {result.loading && !result.data ? (
          <Skeleton lines={6} title={false} />
        ) : (
          result.data && (
            <div className={result.loading ? "is-refreshing" : undefined} aria-busy={result.loading}>
              <DataTable
                rows={rows}
                label="Orders"
                empty={filtered ? "No orders match these filters." : "No orders yet."}
                emptyText={filtered ? "Try changing the filters or search term." : "Orders you create or receive will appear here."}
                onRowClick={(o) => navigate(orderLink(o), { state: orderState })}
                rowClassName={(o) => (selected.includes(o._id) ? "selected" : "")}
                columns={allColumns.filter((column) => !columnPrefs.hidden.includes(column.key))}
              />
              <Pagination
                {...result.data}
                onChange={(page) => setFilters({ ...filters, page })}
              />
            </div>
          )
        )}
      </div>
      {confirming && <Modal title="Confirm selected orders" onClose={() => { if (!batchBusy) setConfirming(false); }}>
        <div className="modal-body">
          <p>Run the confirmation workflow for {selection.length} selected {selection.length === 1 ? "order" : "orders"}.</p>
          <div className="modal-actions">
            <button disabled={batchBusy} onClick={() => setConfirming(false)}>Cancel</button>
            <button className="primary" disabled={batchBusy || !selection.length} onClick={confirmBatch}>{batchBusy ? "Confirming…" : "Confirm orders"}</button>
          </div>
        </div>
      </Modal>}
    </>
  );
}
// One plain label for where a shipment stands.
function shipmentState(s) {
  if (s.tracking)
    return s.syncStatus === "SYNCED"
      ? "Created"
      : "Created, tracking update needs attention";
  if (s.provider === "MANUAL") return "Manual shipment";
  if (s.uncertain || s.providerAccepted || s.creationAttemptedAt)
    return "Requires reconciliation";
  if (s.syncStatus === "ERROR") return "Failed, nothing was sent to the courier";
  return "Pending";
}
export function OrderDetails() {
  const user = useUser();
  const location = useLocation();
  const [search, setSearch] = useSearchParams();
  const { id } = useParams(),
    navigate = useNavigate(),
    order = useApi("/orders/" + id),
    toast = useToast(),
    [timelinePage, setTimelinePage] = useState(1),
    timeline = useApi(search.get("tab") === "activity" ? `/orders/${id}/timeline?page=${timelinePage}` : null),
    [error, setError] = useState(""),
    [errorInfo, setErrorInfo] = useState(null),
    [busy, setBusy] = useState(false),
    [dialog, setDialog] = useState(""),
    [tracking, setTracking] = useState(""),
    [collected, setCollected] = useState(0),
    [providerCancelled, setProviderCancelled] = useState(false),
    [providerDeleted, setProviderDeleted] = useState(false),
    [deleteReason, setDeleteReason] = useState(""),
    [refundAmount, setRefundAmount] = useState(""),
    [refundNote, setRefundNote] = useState(""),
    [refundAllocation, setRefundAllocation] = useState("WHOLE");
  // Set synchronously, so a second tap cannot start another request before
  // the buttons are re-rendered as disabled.
  const acting = useRef(false);
  async function action(path, body = {}) {
    if (acting.current) return;
    acting.current = true;
    setBusy(true);
    setError("");
    setErrorInfo(null);
    try {
      await api(`/orders/${id}/${path}`, { method: "POST", body });
      toast("Order updated.");
      setDialog("");
    } catch (e) {
      setError(e.message);
      setErrorInfo(e.info);
    } finally {
      acting.current = false;
      setBusy(false);
      order.reload();
      timeline.reload();
    }
  }
  async function removeOrder() {
    setBusy(true);
    setError("");
    try {
      await api(`/orders/${id}`, {
        method: "DELETE",
        body: {
          revision: order.data.revision,
          reason: deleteReason,
          providerDeletionConfirmed: providerDeleted,
        },
      });
      navigate(location.state?.returnTo || "/commercial/orders");
    } catch (e) {
      setError(e.message);
      order.reload();
      timeline.reload();
    } finally {
      setBusy(false);
    }
  }
  const o = order.data;
  if (order.loading && !o) return <Loading />;
  if (!o) return <ErrorBox error={order.error} />;
  const s = o.shipment,
    agency = o.deliveryAgency,
    canEdit =
      [
        "NEW",
        "CONFIRMED",
        "PREPARING",
        "READY_TO_SHIP",
        "SHIPPED",
        "OUT_FOR_DELIVERY",
        "FAILED_DELIVERY",
      ].includes(o.status) &&
      !o.deletedAt &&
      (can(user, P.orders.updateAll) ||
        (can(user, P.orders.updateOwn) && o.createdBy?.userId === user._id)),
    canDelete =
      !o.deletedAt &&
      (can(user, P.orders.deleteAll) ||
        (can(user, P.orders.deleteOwn) && o.createdBy?.userId === user._id)),
    canRefund =
      !o.deletedAt &&
      (can(user, P.orders.refundAll) ||
        (can(user, P.orders.refundOwn) && o.createdBy?.userId === user._id)),
    refundable = Math.max(
      0,
      Math.round(
        ((o.payment.amountPaidOnline || 0) +
          (o.payment.amountCollected || 0) -
          (o.refundedAmount || 0)) *
          100,
      ) / 100,
    ),
    manualDeletion = Boolean(
      s &&
      (agency?.integrationType === "MANUAL" ||
        !agency?.capabilities?.deleteShipment),
    );
  const physical = o.items.some((item) => item.business === "LOGIX" && item.type === "PRODUCT");
  const subscription = o.items.some((item) => item.business === "TAMQO" && item.type === "PLAN");
  const issues = o.trackingAvailable && can(user, P["tracking.issue"].view);
  const mayReport = o.trackingAvailable && !o.deletedAt && can(user, P["tracking.issue"].create);
  const tabs = [
    ["overview", "Overview"],
    ...(physical ? [["design", "Design"], ...(o.trackingAvailable ? [["production", "Production"]] : []), ["delivery", "Delivery"]] : []),
    ...(subscription ? [["subscription", "Subscription"]] : []),
    ["finance", "Finance"],
    ...(issues ? [["issues", "Issues"]] : []),
    ["activity", "Activity"],
  ];
  const tab = tabs.some(([key]) => key === search.get("tab")) ? search.get("tab") : "overview";
  const returnTo = location.state?.returnTo || "/commercial/orders";
  const backLabel = returnTo.startsWith("/commercial/subscriptions") ? "Subscriptions" : returnTo.startsWith("/commercial/customers") ? "Customer profile" : returnTo.startsWith("/operations") || returnTo.startsWith("/tracking") ? "Operations queue" : returnTo.startsWith("/workspace") ? "My Work" : "All orders";
  // Header actions. One primary action: the next step of the order's
  // lifecycle the member may take. Destructive actions sit in More actions.
  const live = !o.deletedAt;
  const forward = live
    ? (o.workflow ? [] : o.allowedStatuses).filter(
        (status) =>
          !["CANCELLED", "READY_TO_SHIP"].includes(status) &&
          can(user, status === "CONFIRMED" ? P.orders.confirm : P.orders.prepare),
      )
    : [];
  const canMarkReady = live && can(user, P.orders.markReady) && !o.workflow && o.allowedStatuses.includes("READY_TO_SHIP");
  const canShip =
    live &&
    (o.status === "NEW"
      ? agency?.integrationType === "API"
      : ["CONFIRMED", "PREPARING", "READY_TO_SHIP"].includes(o.status)) &&
    agency?.capabilities?.createShipment &&
    s?.provider !== "MANUAL" &&
    !s?.uncertain &&
    !s?.tracking &&
    !s?.creationAttemptedAt &&
    can(user, P.orders.createShipment);
  const canRefresh = live && (s?.tracking || s?.uncertain) && can(user, P.orders.refreshTracking);
  const canActivate =
    live &&
    o.items.some((i) => i.business === "TAMQO") &&
    !o.tamqoActivatedAt &&
    (can(user, P.orders.updateAll) || (can(user, P.orders.updateOwn) && o.createdBy?.userId === user._id)) &&
    !["NEW", "CANCELLED", "RETURNED", "RETURNING"].includes(o.status);
  const canCancel = live && can(user, P.orders.cancel) && o.allowedStatuses.includes("CANCELLED");
  const primaryStep = forward.length ? `status:${forward[0]}` : canMarkReady ? "ready" : canShip ? "ship" : null;
  const orderActions = (
    <>
      <ActionMenu
        items={[
          live && { label: "Customer tracking link", icon: MapPinned, onClick: () => setDialog("trackingLink") },
          mayReport && { label: "Report an issue", icon: AlertCircle, to: `/operations/order/${id}?panel=report` },
          canRefund && {
            label: "Refund",
            icon: CreditCard,
            disabled: busy || refundable <= 0,
            onClick: () => {
              setRefundAmount("");
              setRefundNote("");
              setRefundAllocation("WHOLE");
              setDialog("refund");
            },
          },
          canCancel && { label: "Cancel order", destructive: true, disabled: busy, onClick: () => setDialog("cancel") },
          canDelete && {
            label: "Delete order",
            icon: Trash2,
            destructive: true,
            disabled: busy,
            onClick: () => {
              setProviderDeleted(false);
              setDialog("delete");
            },
          },
        ]}
      />
      {canEdit && !o.workflow && (
        <Link className="button" to={`/commercial/orders/${id}/edit`} state={{ ...location.state, detailTab: tab }}>
          Edit order
        </Link>
      )}
      {canRefresh && (
        <button type="button" disabled={busy} onClick={() => action("shipment/refresh")}>
          <RefreshCw size={15} />
          Refresh tracking
        </button>
      )}
      {canActivate && (
        <button type="button" disabled={busy} onClick={() => action("activate")}>
          Activate Tamqo
        </button>
      )}
      {canShip && (
        <button type="button" className={primaryStep === "ship" ? "primary" : ""} disabled={busy} onClick={() => action("shipment")}>
          <Truck size={15} />
          {s ? "Retry shipment" : "Create shipment"}
        </button>
      )}
      {canMarkReady && (
        <button type="button" className={primaryStep === "ready" ? "primary" : ""} disabled={busy} onClick={() => action("shipment/ready")}>
          Mark ready to ship
        </button>
      )}
      {forward.map((status) => (
        <button
          key={status}
          type="button"
          className={primaryStep === `status:${status}` ? "primary" : ""}
          disabled={busy}
          onClick={() => action(status === "CONFIRMED" ? "confirm" : "status", { status })}
        >
          {status === "CONFIRMED" ? "Confirm" : status === "PREPARING" ? "Prepare" : `Mark ${human(status)}`}
        </button>
      ))}
    </>
  );
  return (
    <>
      <PageHeader
        back={{ to: returnTo, state: location.state, label: backLabel }}
        title={o.orderNumber}
        badges={
          <>
            <Badge>{o.deletedAt ? "Deleted" : o.status}</Badge>
            {o.trackingAvailable && !o.tracking?.courierOwned && o.tracking?.stage && <Badge tone="info">{o.tracking.stage}</Badge>}
            {o.trackingAvailable && o.tracking?.important && <Badge tone="attention">Important</Badge>}
          </>
        }
        description={`${date(o.createdAt, true)} · ${o.customer.name} · ${human(o.businessType)} · ${money(o.totalOrderValue)}`}
      >
        {orderActions}
      </PageHeader>
      <div className="tabs erp-tabs" role="group" aria-label="Order workspace">
        {tabs.map(([key, label]) => <button key={key} aria-pressed={tab === key} className={tab === key ? "active" : ""} onClick={() => {
          const next = new URLSearchParams(search);
          if (key === "overview") next.delete("tab");
          else next.set("tab", key);
          setSearch(next, { state: location.state });
        }}>{label}</button>)}
      </div>
      {dialog === "trackingLink" && <TrackingLinkDialog orderId={id} onClose={() => setDialog("")} />}
      {errorInfo?.action ? (
        <ShippingError info={errorInfo} />
      ) : (
        <ErrorBox error={error || order.error} />
      )}
      {!s && location.state?.shipmentSync?.error && (
        <ShippingError
          prefix="Order saved. "
          info={location.state.shipmentSync.errorInfo}
          fallback={location.state.shipmentSync.error}
        />
      )}
      <ErrorBox error={location.state?.imageWarning} />
      {["design", "production"].includes(tab) && (o.images?.length > 0 || canEdit) && (
        <Panel title="Order images">
          <div className="detail-body">
            <MediaGallery
              key={o._id}
              endpoint={`/order-media/${o._id}`}
              images={o.images}
              revision={o.revision}
              editable={canEdit}
              disabled={busy}
              onChange={order.reload}
            />
          </div>
        </Panel>
      )}
      {["design", "production"].includes(tab) && <Panel title={tab === "design" ? "Design requirements" : "Production responsibilities"}>
        <div className="detail-body">
          {o.note && <p>{o.note}</p>}
          <DataTable rows={o.items.filter((item) => item.business === "LOGIX")} columns={[
            { key: "name", label: "Product" }, { key: "quantity", label: "Quantity" },
            { key: "specifications", label: "Specifications", render: (item) => item.specifications || "—" },
          ]} />
        </div>
      </Panel>}
      {["design", "production"].includes(tab) && o.trackingAvailable && <Suspense fallback={<Loading />}>
        <TrackingControls orderId={id} embedded={tab} onChange={order.reload} />
      </Suspense>}
      {tab === "subscription" && <Panel title="Tamqo plans">
        <div className="detail-body">
          <p>{o.tamqoActivatedAt ? `Activated on ${date(o.tamqoActivatedAt)}` : "No activation recorded."}</p>
          <DataTable rows={o.items.filter((item) => item.business === "TAMQO")} columns={[
            { key: "name", label: "Plan" }, { key: "quantity", label: "Quantity" },
            { key: "durationDays", label: "Recorded duration", render: (item) => item.durationDays ? `${item.durationDays} days` : "—" },
            { key: "isRenewal", label: "Renewal", render: (item) => item.isRenewal ? "Recorded renewal" : "—" },
          ]} />
        </div>
      </Panel>}
      {tab === "issues" && <Suspense fallback={<Loading />}><TrackingControls orderId={id} embedded="issues" onChange={order.reload} /></Suspense>}
      <div className={tab === "overview" ? "order-form-layout" : undefined}>
        <div>
          {tab === "overview" && <><Panel title="Items & revenue" action={<Package size={18} />}>
            <DataTable
              rows={o.items}
              columns={[
                { key: "name", label: "Product / plan" },
                {
                  key: "business",
                  label: "Business",
                  render: (i) => <Badge>{i.business}</Badge>,
                },
                {
                  key: "unitPrice",
                  label: "Unit price",
                  render: (i) => money(i.unitPrice),
                },
                { key: "quantity", label: "Qty" },
                {
                  key: "subtotal",
                  label: "Subtotal",
                  render: (i) => <b>{money(i.subtotal)}</b>,
                },
              ]}
            />
            <div className="summary-strip">
              {["LOGIX_ONLY", "TAMQO_ONLY", "PARTNERSHIP"].includes(o.businessType) ? (
                <>
                  <div>
                    <span>Tamqo revenue</span>
                    <b>{money(o.tamqoRevenue)}</b>
                  </div>
                  <div>
                    <span>Logix revenue</span>
                    <b>{money(o.logixRevenue)}</b>
                  </div>
                </>
              ) : (
                (o.revenueAllocations || []).map((a) => (
                  <div key={a.brandCode}>
                    <span>{businessLabels[a.brandCode]} revenue</span>
                    <b>{money(a.amount)}</b>
                  </div>
                ))
              )}
              <div>
                <span>Product revenue</span>
                <b>{money(o.productRevenue)}</b>
              </div>
            </div>
            {o.tamqoActivatedAt && (
              <div className="note">
                <Check size={16} />
                Tamqo activated on {date(o.tamqoActivatedAt)}
              </div>
            )}
          </Panel>
          {["overview"].includes(tab) && (o.images?.length > 0 || canEdit) && (
            <Panel title="Order images" subtitle="References for design and production.">
              <div className="detail-body">
                <MediaGallery
                  key={o._id}
                  endpoint={`/order-media/${o._id}`}
                  images={o.images}
                  revision={o.revision}
                  editable={canEdit}
                  disabled={busy}
                  onChange={order.reload}
                />
              </div>
            </Panel>
          )}
          {o.workflow && <OrderWorkflowPanel orderId={id} onChanged={order.reload} />}
          {!o.location && o.note && <Panel title="Notes"><div className="detail-body"><p>{o.note}</p></div></Panel>}
          </>}
          {tab === "delivery" && <Panel
            title="Courier tracking"
            subtitle={`${o.delivery?.agencyName || "Legacy / Unknown"}${s?.provider ? ` / ${s.provider}` : ""}`}
            action={<Truck size={17} />}
          >
            <div className="detail-body">
              {s ? (
                <>
                  <div className="tracking-row">
                    <div>
                      <small>TRACKING NUMBER</small>
                      <h3>{s.tracking || "Not linked yet"}</h3>
                    </div>
                    <Badge>{s.syncStatus}</Badge>
                  </div>
                  <p className="muted">
                    Shipment state:{" "}
                    <b>{shipmentState(s)}</b>
                  </p>
                  <p>
                    External reference: <b>{s.externalId}</b>
                  </p>
                  <p role="status">
                    {s.messageRetour === "Double Tracking" &&
                    s.syncStatus !== "SYNCED"
                      ? "Duplicate tracking found \u2014 reconciling"
                      : s.syncStatus === "ERROR"
                        ? "Shipment synchronization failed"
                        : s.uncertain
                          ? "Shipment awaiting verification"
                          : s.syncStatus === "SYNCED"
                            ? "Shipment synchronized"
                            : "Shipment awaiting verification"}
                  </p>
                  <p>Provider Status: {s.providerStatus || "Not reported"}</p>
                  <p>CRM Status: {s.status ? human(s.status) : "Not mapped"}</p>
                  {s.providerStatus && (s.provider === "ABEX" ? !s.providerStatusMapped : !s.status) && (
                    <Badge tone="confirmed">Unmapped provider status</Badge>
                  )}
                  {s.providerParcelId && <p>ABEX parcel ID {s.providerParcelId}</p>}
                  <p>
                    Provider Situation ID:{" "}
                    {s.providerSituationId || "Not reported"}
                  </p>
                  <p>
                    Last sync:{" "}
                    {s.lastSyncedAt
                      ? new Date(s.lastSyncedAt).toLocaleString("en-GB", {
                          timeZone: "Africa/Algiers",
                        })
                      : "Never"}
                  </p>
                  <ShippingError
                    info={
                      s.lastErrorInfo?.message === s.lastError
                        ? s.lastErrorInfo
                        : null
                    }
                    fallback={s.lastError}
                  />
                  {s.uncertain && (
                    <div className="note">
                      <AlertCircle size={17} />
                      {s.pendingReadinessStateId
                        ? "Refresh tracking to verify the pending readiness update."
                        : "Refresh tracking to check for an existing courier parcel."}
                    </div>
                  )}
                  {!o.deletedAt &&
                    !s.tracking &&
                    (s.provider === "MANUAL" || s.creationAttemptedAt) &&
                    can(user, P.orders.refreshTracking) && (
                      <button
                        disabled={busy}
                        onClick={() => setDialog("reconcile")}
                      >
                        Reconcile shipment
                      </button>
                    )}
                </>
              ) : (
                <>
                  <p>No shipment has been created for this order.</p>
                  <p className="muted">
                    {agency?.integrationType === "API"
                      ? "Use Create shipment to attempt courier synchronization."
                      : "Confirm the order, then create its manual shipment."}
                  </p>
                </>
              )}
            </div>
          </Panel>}
          {tab === "activity" && <Panel
            title="Order timeline"
            action={<History size={18} />}
          >
            <ErrorBox error={timeline.error} />
            {timeline.loading && !timeline.data && <Loading />}
            <div className="timeline">
              {timeline.data?.items.map((event) => (
                <div key={event._id}>
                  <i />
                  <div>
                    <b>{event.message}</b>
                    <p>
                      {typeof event.actor === "object"
                        ? event.actor?.name
                        : event.actor ||
                          (event.source === "DELIVERY_PROVIDER"
                            ? "Delivery provider"
                            : "Legacy / Unknown")}{" "}
                      ·{" "}
                      {new Date(event.createdAt).toLocaleString("en-GB", {
                        timeZone: "Africa/Algiers",
                      })}
                    </p>
                  </div>
                </div>
              ))}
            </div>
            {timeline.data && <Pagination {...timeline.data} onChange={setTimelinePage} />}
            {o.trackingAvailable && can(user, P.audit.view) && <div className="detail-body">
              <Link className="text-link" to={`/operations/order/${id}?panel=history`}>Tracking history</Link>
            </div>}
          </Panel>}
        </div>
        {["overview", "finance"].includes(tab) && <aside>
          <Panel title="Payment summary" action={<CreditCard size={18} />}>
            <div className="summary-lines">
              <div>
                <span>Products</span>
                <b>{money(o.productRevenue)}</b>
              </div>
              <div>
                <span>Delivery</span>
                <b>{money(o.deliveryCharged)}</b>
              </div>
              <div className="summary-total">
                <span>Original total</span>
                <b>{money(o.totalOrderValue)}</b>
              </div>
              <div>
                <span>Payment</span>
                <Badge>{o.payment.method}</Badge>
              </div>
              <div>
                <span>Paid online</span>
                <b>{money(o.payment.amountPaidOnline)}</b>
              </div>
              <div>
                <span>Courier to collect</span>
                <b>{money(o.payment.amountToCollect)}</b>
              </div>
              <div>
                <span>Courier collected</span>
                <b>{money(o.payment.amountCollected)}</b>
              </div>
              <div>
                <span>Refunded</span>
                <b>{money(o.refundedAmount || 0)}</b>
              </div>
              <div>
                <span>Net received</span>
                <b>
                  {money(
                    (o.payment.amountPaidOnline || 0) +
                      (o.payment.amountCollected || 0) -
                      (o.refundedAmount || 0),
                  )}
                </b>
              </div>
              <div className="collection">
                <span>Outstanding</span>
                <b>
                  {money(
                    Math.max(
                      0,
                      o.payment.amountToCollect - o.payment.amountCollected,
                    ),
                  )}
                </b>
              </div>
            </div>
            {!o.deletedAt &&
              !["CANCELLED", "RETURNED"].includes(o.status) &&
              (can(user, P.orders.updateAll) ||
                (can(user, P.orders.updateOwn) &&
                  o.createdBy?.userId === user._id)) && (
                <div className="form-padding">
                  <button
                    className="full"
                    onClick={() => {
                      setCollected(o.payment.amountCollected);
                      setDialog("payment");
                    }}
                  >
                    Record courier collection
                  </button>
                </div>
              )}
          </Panel>
          {tab === "overview" && (
            <>
            <Panel title="Customer" action={<User size={17} />}>
              <div className="detail-body">
                <h3>{o.customer.name}</h3>
                <dl className="definition-list">
                  <div><dt>Phone</dt><dd><a className="text-link" href={`tel:${o.customer.normalizedPhone}`}>{o.customer.phoneA}</a></dd></div>
                  {o.customer.phoneB && <div><dt>Second phone</dt><dd>{o.customer.phoneB}</dd></div>}
                  <div><dt>International</dt><dd>{o.customer.normalizedPhone}</dd></div>
                  <div><dt>Order source</dt><dd>{o.source.name}</dd></div>
                  <div><dt>Placed by</dt><dd>{o.createdBy?.name || "Legacy / Unknown"}</dd></div>
                  {o.location && <div><dt>Agency</dt><dd>{o.delivery?.agencyName || "Legacy / Unknown"}</dd></div>}
                </dl>
                {!o.location && o.note && <p className="note">{o.note}</p>}
                {o.customerId && can(user, P.customers.view) && (
                  <Link className="text-link" to={`/commercial/customers?id=${o.customerId?._id || o.customerId}`}>View customer profile</Link>
                )}
              </div>
            </Panel>
            {o.location && <Panel title="Delivery address" action={<MapPin size={17} />}>
              <div className="detail-body">
                <h3>{o.location.wilayaName}</h3>
                <p>{o.location.commune}</p>
                <p>{o.location.address}</p>
                <hr />
                <p>
                  {o.delivery.type === "HOME"
                    ? "Home delivery"
                    : "Stop desk (pickup office)"}{" "}
                  · {o.delivery.exchange ? "Exchange" : "Normal parcel"}
                </p>
                {o.delivery.type === "STOP_DESK" &&
                  (o.delivery.pickupHubName || s?.pickupHubName) && (
                    <p>
                      Pickup office:{" "}
                      <b>{o.delivery.pickupHubName || s.pickupHubName}</b>
                    </p>
                  )}
                {o.note && <p className="note">{o.note}</p>}
              </div>
            </Panel>}
            </>
          )}
        </aside>}
      </div>
      {dialog === "refund" && (
        <Modal title="Refund received payment" onClose={() => setDialog("")}>
          <form
            className="modal-body"
            onSubmit={(e) => {
              e.preventDefault();
              action("refund", {
                revision: o.revision,
                amount: Number(refundAmount),
                allocation: refundAllocation,
                note: refundNote,
              });
            }}
          >
            <p>
              Available to refund: <b>{money(refundable)}</b>. The original
              items and order total stay intact.
            </p>
            <Field label="Refund amount (DA)">
              <input
                required
                type="number"
                min="0.01"
                max={refundable}
                step="0.01"
                value={refundAmount}
                onChange={(e) => setRefundAmount(e.target.value)}
              />
            </Field>
            {(o.businessType === "PARTNERSHIP" || o.businessType === "MULTI_BRAND") && (
              <Field label="Allocate refund to">
                <select
                  value={refundAllocation}
                  onChange={(e) => setRefundAllocation(e.target.value)}
                >
                  <option value="WHOLE">Whole order (proportional)</option>
                  {(o.businessType === "PARTNERSHIP" ? ["LOGIX", "TAMQO"] : o.brandCodes || []).map((code) => (
                    <option key={code} value={code}>{businessLabels[code]}</option>
                  ))}
                </select>
              </Field>
            )}
            <Field label="Reason / note (optional)">
              <textarea
                maxLength={2000}
                value={refundNote}
                onChange={(e) => setRefundNote(e.target.value)}
              />
            </Field>
            <ErrorBox error={error} />
            <div className="modal-actions">
              <button type="button" onClick={() => setDialog("")}>
                Keep order
              </button>
              <button
                className="primary"
                disabled={
                  busy ||
                  Number(refundAmount) <= 0 ||
                  Number(refundAmount) > refundable
                }
              >
                Record refund
              </button>
            </div>
          </form>
        </Modal>
      )}
      {dialog === "delete" && (
        <Modal
          title="Delete this order from CRM?"
          onClose={() => setDialog("")}
        >
          <div className="modal-body">
            <p>
              The order will be hidden from normal lists, reports and delivery
              sync. Its record, shipment and audit history remain available to
              administrators.
            </p>
            {s && (
              <div className="note">
                {manualDeletion
                  ? s?.provider === "ABEX"
                    ? "Resolve the parcel in the ABEX portal before deleting the CRM order."
                    : "First mark the parcel Supprimée at the delivery agency. CRM deletion does not delete the agency parcel for you."
                  : "The delivery agency parcel will be deleted first through its supported integration."}
              </div>
            )}
            {manualDeletion && (
              <label className="checkbox-field">
                <input
                  type="checkbox"
                  checked={providerDeleted}
                  onChange={(e) => setProviderDeleted(e.target.checked)}
                />
                {s?.provider === "ABEX" ? "I resolved the parcel in the ABEX portal." : "I marked the agency parcel Supprimée."}
              </label>
            )}
            <Field label="Delete reason (optional)">
              <textarea
                maxLength={2000}
                value={deleteReason}
                onChange={(e) => setDeleteReason(e.target.value)}
              />
            </Field>
            <ErrorBox error={error} />
            <div className="modal-actions">
              <button onClick={() => setDialog("")}>Keep order</button>
              <button
                className="danger"
                disabled={busy || (manualDeletion && !providerDeleted)}
                onClick={removeOrder}
              >
                Delete order
              </button>
            </div>
          </div>
        </Modal>
      )}
      {dialog === "cancel" && (
        <Modal title="Cancel this order?" onClose={() => setDialog("")}>
          <div className="modal-body">
            <p>
              The order and its history will remain available. Cancelling
              removes it from realized sales.
            </p>
            {s?.creationAttemptedAt && (
              <div className="note">
                Cancel this parcel with the delivery agency first. This
                workspace has no documented courier cancellation endpoint.
              </div>
            )}
            <label className="checkbox-field" hidden={!s?.creationAttemptedAt}>
              <input
                type="checkbox"
                checked={providerCancelled}
                onChange={(e) => setProviderCancelled(e.target.checked)}
              />
              I confirmed cancellation with the courier
            </label>
            <ErrorBox error={error} />
            <div className="modal-actions">
              <button onClick={() => setDialog("")}>Keep order</button>
              <button
                className="danger"
                disabled={
                  busy || (s?.creationAttemptedAt && !providerCancelled)
                }
                onClick={() =>
                  action("cancel", {
                    providerCancellationConfirmed: providerCancelled,
                  })
                }
              >
                Cancel order
              </button>
            </div>
          </div>
        </Modal>
      )}
      {dialog === "payment" && (
        <Modal title="Record courier collection" onClose={() => setDialog("")}>
          <form
            className="modal-body"
            onSubmit={(e) => {
              e.preventDefault();
              action("payment", { amountCollected: Number(collected) });
            }}
          >
            <Field label="Total collected by courier (DA)">
              <input
                type="number"
                required
                min="0"
                max={o.payment.amountToCollect}
                step="0.01"
                value={collected}
                onChange={(e) => setCollected(e.target.value)}
              />
            </Field>
            <p className="muted">
              Enter the cumulative collection, not an additional payment.
            </p>
            <ErrorBox error={error} />
            <button className="primary" disabled={busy}>
              Save collection
            </button>
          </form>
        </Modal>
      )}
      {dialog === "reconcile" && (
        <Modal title="Reconcile courier shipment" onClose={() => setDialog("")}>
          <div className="modal-body">
            <p>
              Find <b>{o.orderNumber}</b> as the external reference in your
              courier portal. Link only the parcel belonging to this order.
            </p>
            <Field label="Verified tracking number">
              <input
                value={tracking}
                onChange={(e) => setTracking(e.target.value)}
              />
            </Field>
            <ErrorBox error={error} />
            <div className="modal-actions">
              <button
                disabled={busy || !tracking}
                onClick={() => action("shipment/reconcile", { tracking })}
              >
                Link verified tracking
              </button>
            </div>
            {s?.provider === agency?.apiProvider && !s.providerParcelId && !s.providerAccepted &&
              s.provider !== "MANUAL" && (
              <>
                <hr />
                <p>
                  If you verified that no parcel exists, unlock one new creation
                  attempt.
                </p>
                <button
                  className="danger-text"
                  disabled={busy}
                  onClick={() =>
                    action("shipment/reconcile", { absentConfirmed: true })
                  }
                >
                  I verified that no parcel exists
                </button>
              </>
            )}
          </div>
        </Modal>
      )}
    </>
  );
}
