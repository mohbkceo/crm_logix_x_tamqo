import { lazy, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ArrowUpRight, BriefcaseBusiness, CalendarClock } from "lucide-react";
import {
  useBusiness,
  businessLabels,
} from "../../app/providers/BusinessContext";
import { orderRead } from "../../app/navigation/sections";
import { P, can, hasBusinessAccess, useUser } from "../../access";
import { date, human, money, params, useApi } from "../../api";
import {
  Badge,
  DataTable,
  Empty,
  ErrorBox,
  Loading,
  PageHeader,
  Pagination,
} from "../../components";
const Tracking = lazy(() =>
  import("../../pages/Tracking").then(({ Tracking }) => ({
    default: Tracking,
  })),
);
const Orders = lazy(() =>
  import("../../pages/Orders").then(({ Orders }) => ({ default: Orders })),
);

const metrics = {
  confirmation: ["Awaiting confirmation", "/commercial/orders?status=NEW"],
  design: ["Awaiting design", "/operations/design"],
  production: ["At production", "/operations/production"],
  shipping: [
    "Ready to ship",
    "/operations/delivery?courierStatus=READY_TO_SHIP",
  ],
  issues: ["Orders with open issues", "/operations/issues"],
  failed: ["Failed deliveries", "/commercial/orders?status=FAILED_DELIVERY"],
  activation: [
    "Pending activations",
    "/commercial/subscriptions?subscription=PENDING",
  ],
  outstanding: [
    "Orders with outstanding collections",
    "/finance/payments?view=OUTSTANDING",
  ],
};

export function Overview() {
  const { business } = useBusiness();
  const user = useUser();
  const result = useApi("/workspace/overview?" + params({ context: business }));
  const hasOrders = orderRead.some((permission) => can(user, permission));
  const hasWork =
    hasOrders ||
    (can(user, P.tracking.view) &&
      business !== "TAMQO" &&
      hasBusinessAccess(user, "LOGIX"));
  return (
    <>
      <PageHeader
        title="Workspace overview"
        description={businessLabels[business]}
      >
        {hasWork && (
          <Link to="/workspace/my-work">
            <BriefcaseBusiness size={16} /> My Work
          </Link>
        )}
        {hasWork && (
          <Link to="/workspace/activity">
            <CalendarClock size={16} /> Activity
          </Link>
        )}
      </PageHeader>
      <ErrorBox error={result.error} />
      {result.loading && !result.data ? (
        <Loading />
      ) : (
        result.data &&
        (Object.keys(result.data).length ? (
          <section className="erp-queue-list" aria-label="Operational queues">
            {Object.entries(result.data).map(([key, count]) => {
              const [label, to] = metrics[key];
              return (
                <Link key={key} to={to}>
                  <span>{label}</span>
                  <strong>{count}</strong>
                  <ArrowUpRight size={15} aria-hidden="true" />
                </Link>
              );
            })}
          </section>
        ) : (
          <Empty
            title="No operational queues in this context"
            description="Choose another authorized business or open a module from the navigation."
          />
        ))
      )}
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

export function QueueTabs({ label, options, value, onChange }) {
  return (
    <div className="tabs erp-tabs" role="group" aria-label={label}>
      {options.map(([key, name]) => (
        <button
          key={key}
          className={key === value ? "active" : ""}
          aria-pressed={value === key}
          onClick={() => onChange(key)}
        >
          {name}
        </button>
      ))}
    </div>
  );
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
