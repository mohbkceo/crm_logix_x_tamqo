import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { date, human, params, useApi } from "../../api";
import {
  Badge,
  DataTable,
  ErrorBox,
  Field,
  Loading,
  PageHeader,
  Pagination,
} from "../../components";
import { useBusiness } from "../../app/providers/BusinessContext";
import { OPERATIONAL_ROLES } from "../../../../shared/tracking.js";

const views = ["OPEN", "BLOCKING", "CRITICAL", "RESOLVED"];
export function Issues() {
  const { business } = useBusiness();
  const [search, setSearch] = useSearchParams();
  const [page, setPage] = useState(1);
  const view = views.includes(search.get("view")) ? search.get("view") : "OPEN";
  const team = OPERATIONAL_ROLES.includes(search.get("team"))
    ? search.get("team")
    : "";
  const order = search.get("order");
  const result = useApi(
    "/workspace/issues?" +
      params({ view, team, order, page, context: business }),
  );
  function filter(key, value) {
    setPage(1);
    setSearch((current) => {
      const next = new URLSearchParams(current);
      if (value) next.set(key, value);
      else next.delete(key);
      return next;
    });
  }
  return (
    <>
      <PageHeader
        title="Issues"
        description="Review operational reports and open the related order to resolve them."
      />
      <div className="tabs erp-tabs" role="group" aria-label="Issue status">
        {views.map((option) => (
          <button
            key={option}
            className={option === view ? "active" : ""}
            aria-pressed={option === view}
            onClick={() => filter("view", option)}
          >
            {human(option)}
          </button>
        ))}
      </div>
      <div className="panel">
        <div className="list-toolbar">
          <Field label="Responsible team">
            <select
              value={team}
              onChange={(event) => filter("team", event.target.value)}
            >
              <option value="">All teams</option>
              {OPERATIONAL_ROLES.map((role) => (
                <option key={role} value={role}>
                  {human(role)}
                </option>
              ))}
            </select>
          </Field>
          {order && (
            <button onClick={() => filter("order", "")}>
              Clear order filter
            </button>
          )}
        </div>
        <ErrorBox error={result.error} />
        {result.loading && !result.data && <Loading />}
        {result.data && (
          <>
            <DataTable
              rows={result.data.items}
              empty="No issues match these filters"
              columns={[
                {
                  key: "order",
                  label: "Order",
                  render: (row) => (
                    <Link
                      className="order-id"
                      to={`/operations/order/${row.order._id}?panel=issues`}
                    >
                      {row.order.orderNumber}
                    </Link>
                  ),
                },
                {
                  key: "type",
                  label: "Report",
                  render: (row) => row.typeSnapshot?.label || "—",
                },
                {
                  key: "severity",
                  label: "Severity",
                  render: (row) => (
                    <>
                      <Badge>{row.severity}</Badge>
                      {row.blocking && " · Blocking"}
                    </>
                  ),
                },
                {
                  key: "team",
                  label: "Responsible team",
                  render: (row) =>
                    row.typeSnapshot?.responsibleTeam
                      ? human(row.typeSnapshot.responsibleTeam)
                      : "—",
                },
                {
                  key: "createdAt",
                  label: "Opened",
                  render: (row) => date(row.createdAt, true),
                },
                ...(view === "RESOLVED"
                  ? [
                      {
                        key: "resolvedAt",
                        label: "Resolved",
                        render: (row) => date(row.resolvedAt, true),
                      },
                    ]
                  : []),
              ]}
            />
            <Pagination {...result.data} onChange={setPage} />
          </>
        )}
      </div>
    </>
  );
}
