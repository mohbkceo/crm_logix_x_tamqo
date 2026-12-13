import { lazy, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  Activity,
  BadgeDollarSign,
  Boxes,
  BriefcaseBusiness,
  CalendarClock,
  ChevronRight,
  CircleAlert,
  ClipboardList,
  PenTool,
  PhoneCall,
  Plus,
  Receipt,
  TriangleAlert,
  Truck,
} from "lucide-react";
import {
  useBusiness,
  businessLabels,
} from "../../app/providers/BusinessContext";
import { allPages, analyticsRead, mayOpen, orderRead } from "../../app/navigation/sections";
import { P, can, hasBusinessAccess, useUser } from "../../access";
import { date, human, money, number, params, useApi } from "../../api";
import {
  Badge,
  DataTable,
  Empty,
  ErrorBox,
  Loading,
  PageHeader,
  Pagination,
  Panel,
  Skeleton,
  Tabs,
  ViewLink,
} from "../../components";
const Tracking = lazy(() =>
  import("../../pages/Tracking").then(({ Tracking }) => ({
    default: Tracking,
  })),
);
const Orders = lazy(() =>
  import("../../pages/Orders").then(({ Orders }) => ({ default: Orders })),
);

// Operational queues returned by /workspace/overview. The server decides
// which queues apply to the member (permissions, business, modules); each
// links to the filtered list where the work is done.
const queues = {
  confirmation: ["Awaiting confirmation", "/commercial/orders?status=NEW", "attention", PhoneCall, "Orders to confirm with the customer"],
  failed: ["Failed deliveries", "/commercial/orders?status=FAILED_DELIVERY", "critical", TriangleAlert, "Reschedule or return"],
  issues: ["Orders with open issues", "/operations/issues", "critical", CircleAlert, "Reported problems to resolve"],
  activation: ["Pending activations", "/commercial/subscriptions?subscription=PENDING", "attention", ClipboardList, "Subscriptions to activate"],
  outstanding: ["Orders with outstanding collections", "/finance/payments?view=OUTSTANDING", "attention", BadgeDollarSign, "Amounts not yet collected"],
  design: ["Awaiting design", "/operations/design", "progress", PenTool, "Preparing specifications"],
  production: ["At production", "/operations/production", "progress", Boxes, "Being produced"],
  shipping: ["Ready to ship", "/operations/delivery?courierStatus=READY_TO_SHIP", "progress", Truck, "Hand over to the courier"],
};
const attentionKeys = ["confirmation", "failed", "issues", "activation", "outstanding"];
const progressKeys = ["design", "production", "shipping"];

function QueueList({ entries }) {
  return (
    <ul className="queue-list">
      {entries.map(([key, count]) => {
        const [label, to, tone, Icon, hint] = queues[key];
        return (
          <li key={key} className={count === 0 ? "zero" : tone === "critical" ? "critical" : tone === "attention" ? "urgent" : ""}>
            <Link to={to}>
              <span className="queue-icon" aria-hidden="true">
                <Icon size={16} />
              </span>
              <span className="queue-text">
                <span>{label}</span>
                <small>{hint}</small>
              </span>
              <strong>{count}</strong>
              <ChevronRight size={16} aria-hidden="true" />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

const periods = [
  ["today", "Today"],
  ["7d", "7 days"],
  ["30d", "30 days"],
];
// Headline performance from the server's reporting definitions
// (/analytics). Nothing is computed here. Gross sales count confirmed,
// uncancelled orders; net sales count realized orders (delivered, or
// activated subscriptions) after refunds. Neither is collected cash.
function Performance({ scope }) {
  const [period, setPeriod] = useState("7d");
  const report = useApi(`/analytics/${scope}?` + params({ period }));
  const m = report.data?.metrics;
  const kpis = [
    ["Orders", "totalOrders", "number", "/commercial/orders"],
    ["Gross sales", "grossSales", "money", "/intelligence/sales"],
    ["Net sales", "netSales", "money", "/intelligence/sales"],
    ["Confirmation rate", "confirmationRate", "percent", "/intelligence/operations"],
    ["Delivery success", "deliverySuccessRate", "percent", "/intelligence/operations"],
  ];
  return (
    <Panel
      title="Performance"
      subtitle="Orders placed in the period. Gross sales: confirmed orders. Net sales: delivered or activated, after refunds. Collected cash is in Finance."
      action={<Tabs label="Performance period" options={periods} value={period} onChange={setPeriod} />}
    >
      {report.error ? (
        <ErrorBox error={report.error} />
      ) : !m ? (
        <Skeleton lines={2} title={false} />
      ) : (
        <div className={`kpi-strip${report.loading ? " is-refreshing" : ""}`}>
          {kpis.map(([label, key, format, to]) => (
            <Link key={key} to={to}>
              <span>{label}</span>
              <strong>
                {format === "money" ? money(m[key]) : format === "percent" ? `${number(m[key])}%` : number(m[key])}
              </strong>
            </Link>
          ))}
        </div>
      )}
      <div className="panel-footer" style={{ justifyContent: "flex-start" }}>
        <ViewLink to="/intelligence/business">View analytics</ViewLink>
      </div>
    </Panel>
  );
}

function RecentActivity({ business }) {
  const result = useApi("/workspace/activity?" + params({ page: 1, limit: 6, context: business }));
  const items = result.data?.items?.slice(0, 6) || [];
  return (
    <Panel title="Recent activity" action={<ViewLink to="/workspace/activity">View all</ViewLink>}>
      {result.error ? (
        <ErrorBox error={result.error} />
      ) : !result.data ? (
        <Skeleton lines={4} title={false} />
      ) : items.length ? (
        <ul className="activity-list">
          {items.map((event, index) => (
            <li key={event._id || index}>
              <Link
                className="order-id"
                to={event.tracking ? `/operations/order/${event.order._id}` : `/commercial/orders/${event.order._id}`}
              >
                {event.order.orderNumber}
              </Link>
              {event.to ? <Badge>{event.to}</Badge> : <span />}
              <small>
                {human(event.event.replace(/^TRACKING_/, ""))} · {event.actor || "System"} · {date(event.at, true)}
              </small>
            </li>
          ))}
        </ul>
      ) : (
        <Empty title="No recent activity" text="Order changes in this context will appear here." icon={Activity} />
      )}
    </Panel>
  );
}

export function Overview() {
  const { business, options } = useBusiness();
  const user = useUser();
  const result = useApi("/workspace/overview?" + params({ context: business }));
  const hasOrders = orderRead.some((permission) => can(user, permission));
  const hasWork =
    hasOrders ||
    (can(user, P.tracking.view) &&
      business !== "TAMQO" &&
      hasBusinessAccess(user, "LOGIX"));
  const analytics = analyticsRead.some((permission) => can(user, permission));
  // Server reports cover all brands or one brand of the organization.
  const scope = business.toLowerCase();
  const data = result.data || {};
  const attention = attentionKeys.filter((key) => key in data).map((key) => [key, data[key]]);
  const progress = progressKeys.filter((key) => key in data).map((key) => [key, data[key]]);
  const waiting = attention.reduce((sum, [, count]) => sum + count, 0);
  const actions = [
    options.length > 1 && can(user, P.orders.create) && ["/commercial/orders/new", "Create order", Plus],
    options.length > 1 && can(user, P.sales.create) && mayOpen(user, allPages["/commercial/direct-sales"], business) &&
      ["/commercial/direct-sales?create=1", "Record direct sale", BadgeDollarSign],
    options.length > 1 && can(user, P.expenses.create) && mayOpen(user, allPages["/finance/expenses"], business) &&
      ["/finance/expenses?create=1", "Add expense", Receipt],
    hasWork && ["/workspace/my-work", "Open my work", BriefcaseBusiness],
    hasWork && ["/workspace/activity", "View activity", CalendarClock],
  ].filter(Boolean);
  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  return (
    <>
      <PageHeader
        title="Workspace overview"
        description={`${greeting}, ${user.name?.split(" ")[0] || ""}. ${businessLabels[business]}${
          result.data && attention.length ? ` · ${waiting} ${waiting === 1 ? "item needs" : "items need"} attention` : ""
        }`}
      >
        {hasWork && (
          <Link to="/workspace/my-work">
            <BriefcaseBusiness size={16} /> My Work
          </Link>
        )}
      </PageHeader>
      <ErrorBox error={result.error} />
      <div className="home-grid">
        <div>
          {result.loading && !result.data ? (
            <Panel title="Needs attention">
              <Skeleton lines={4} title={false} />
            </Panel>
          ) : !attention.length && !progress.length ? (
            <Panel>
              <Empty
                title="No operational queues in this context"
                text="Choose another authorized business or open a module from the navigation."
              />
            </Panel>
          ) : (
            <>
              {attention.length > 0 && (
                <Panel title="Needs attention" subtitle="Work waiting on your team, most urgent first." className="queue-panel">
                  <QueueList entries={attention} />
                </Panel>
              )}
              {progress.length > 0 && (
                <Panel title="In progress" subtitle="Orders moving through operations.">
                  <QueueList entries={progress} />
                </Panel>
              )}
            </>
          )}
          {analytics && <Performance key={scope} scope={scope} />}
        </div>
        <div>
          {actions.length > 0 && (
            <Panel title="Quick actions">
              <nav className="quick-actions" aria-label="Quick actions">
                {actions.map(([to, label, Icon]) => (
                  <Link key={to} to={to}>
                    <Icon size={16} aria-hidden="true" />
                    {label}
                  </Link>
                ))}
              </nav>
            </Panel>
          )}
          {hasWork && <RecentActivity business={business} />}
        </div>
      </div>
    </>
  );
}

const workViews = [
  ["attention", "Requires Attention"],
  ["assigned", "Assigned to Me"],
  ["available", "Available Work"],
  ["progress", "In Progress"],
  ["completed", "Completed"],
];

// Kept for existing imports; the shared Tabs component renders it.
export function QueueTabs(props) {
  return <Tabs {...props} />;
}

export function MyWork() {
  const { business } = useBusiness();
  const user = useUser();
  const [search, setSearch] = useSearchParams();
  const work = workViews.some(([key]) => key === search.get("work"))
    ? search.get("work")
    : "attention";
  const tracking =
    can(user, P.tracking.view) &&
    business !== "TAMQO" &&
    hasBusinessAccess(user, "LOGIX");
  const commercial = orderRead.some((permission) => can(user, permission));
  const source =
    tracking && (!commercial || search.get("queue") !== "commercial")
      ? "operations"
      : "commercial";
  return (
    <>
      <PageHeader title="My Work" description={businessLabels[business]} />
      {tracking && commercial && (
        <QueueTabs
          label="Work queue"
          options={[
            ["operations", "Operations"],
            ["commercial", "Commercial"],
          ]}
          value={source}
          onChange={(queue) =>
            setSearch((current) => {
              const next = new URLSearchParams(current);
              next.set("queue", queue);
              return next;
            })
          }
        />
      )}
      {(tracking || commercial) && (
        <QueueTabs
          label="Work status"
          value={work}
          options={
            source === "operations"
              ? workViews
              : workViews.map(([key, label]) => [
                  key,
                  key === "assigned" ? "Created by Me" : label,
                ])
          }
          onChange={(key) =>
            setSearch((current) => {
              const next = new URLSearchParams(current);
              next.set("work", key);
              return next;
            })
          }
        />
      )}
      {source === "operations" ? (
        <Tracking key={work} context={business} work={work} />
      ) : commercial ? (
        <Orders key={work} work={work} />
      ) : (
        <Empty title="No work queues in this business context" />
      )}
    </>
  );
}

export function ActivityFeed() {
  const { business } = useBusiness();
  const [page, setPage] = useState(1);
  const result = useApi(
    "/workspace/activity?" + params({ page, context: business }),
  );
  return (
    <>
      <PageHeader
        title="Activity"
        description="Recent changes to orders you can access."
      />
      <ErrorBox error={result.error} />
      {result.loading && !result.data && <Loading />}
      {result.data && (
        <div className="panel">
          <DataTable
            rows={result.data.items}
            empty="No activity in this context"
            columns={[
              {
                key: "at",
                label: "When",
                render: (event) => date(event.at, true),
              },
              {
                key: "order",
                label: "Order",
                render: (event) => (
                  <Link
                    className="order-id"
                    to={
                      event.tracking
                        ? `/operations/order/${event.order._id}`
                        : `/commercial/orders/${event.order._id}`
                    }
                  >
                    {event.order.orderNumber}
                  </Link>
                ),
              },
              {
                key: "event",
                label: "Event",
                render: (event) => human(event.event.replace(/^TRACKING_/, "")),
              },
              {
                key: "to",
                label: "Status",
                render: (event) => (event.to ? <Badge>{event.to}</Badge> : "—"),
              },
              { key: "actor", label: "Updated by" },
            ]}
          />
          <Pagination {...result.data} onChange={setPage} />
        </div>
      )}
    </>
  );
}

export function Payments() {
  const { business } = useBusiness();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useSearchParams();
  const options = [
    ["OUTSTANDING", "Outstanding"],
    ["PREPAYMENTS", "Prepayments"],
    ["PAID", "Fully paid"],
    ["COLLECTED", "Courier collections"],
    ["ALL", "All"],
  ];
  const view = options.some(([key]) => key === search.get("view"))
    ? search.get("view")
    : "OUTSTANDING";
  const result = useApi(
    "/workspace/payments?" + params({ context: business, page, view }),
  );
  return (
    <>
      <PageHeader
        title="Payments & collections"
        description="Recorded prepayments, courier collections, and outstanding amounts. Partnership rows show whole-order payments."
      />
      <QueueTabs
        label="Payment view"
        options={options}
        value={view}
        onChange={(next) => {
          setPage(1);
          setSearch((current) => {
            const updated = new URLSearchParams(current);
            updated.set("view", next);
            return updated;
          });
        }}
      />
      <ErrorBox error={result.error} />
      {result.loading && !result.data && <Loading />}
      {result.data && (
        <div className="panel">
          <DataTable
            rows={result.data.items}
            empty="No payments in this view"
            columns={[
              {
                key: "orderNumber",
                label: "Order",
                render: (o) => (
                  <Link
                    className="order-id"
                    to={`/commercial/orders/${o._id}?tab=finance`}
                  >
                    {o.orderNumber}
                  </Link>
                ),
              },
              {
                key: "businessType",
                label: "Business",
                render: (o) => human(o.businessType),
              },
              {
                key: "status",
                label: "Order status",
                render: (o) => <Badge>{o.status}</Badge>,
              },
              {
                key: "paid",
                label: "Prepaid",
                render: (o) => money(o.payment?.amountPaidOnline),
              },
              {
                key: "collected",
                label: "Courier collected",
                render: (o) => money(o.payment?.amountCollected),
              },
              {
                key: "outstanding",
                label: "Outstanding",
                render: (o) => money(o.outstanding),
              },
              {
                key: "refund",
                label: "Refunded",
                render: (o) => money(o.refundedAmount),
              },
            ]}
          />
          <Pagination {...result.data} onChange={setPage} />
        </div>
      )}
    </>
  );
}
