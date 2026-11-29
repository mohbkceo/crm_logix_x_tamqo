import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { P, can, useUser } from "../../access";
import { params, useApi, useDebounced } from "../../api";
import { ErrorBox, Field, Loading, Modal } from "../../components";
import { useBusiness } from "../providers/BusinessContext";
import { allPages, mayOpen } from "./sections";

const entities = [
  [
    "orders",
    "Orders",
    (row) => `/commercial/orders/${row._id}`,
    (row) =>
      `${row.orderNumber} · ${row.label}${row.tracking ? ` · ${row.tracking}` : ""}`,
  ],
  [
    "customers",
    "Customers",
    (row) => `/commercial/customers?id=${row._id}`,
    (row) => `${row.name} · ${row.phoneA}`,
  ],
  [
    "products",
    "Products",
    (row) => `/catalog/products?id=${row._id}`,
    (row) => row.name,
  ],
  [
    "plans",
    "Subscription Plans",
    (row) => `/catalog/plans?id=${row._id}`,
    (row) => row.name,
  ],
  [
    "employees",
    "Employees",
    (row) => `/organization/employees?id=${row._id}`,
    (row) => row.name,
  ],
];

export function CommandMenu({ onClose }) {
  const user = useUser();
  const { business, options } = useBusiness();
  const [search, setSearch] = useState("");
  const field = useRef(null);
  useEffect(() => {
    field.current?.focus();
  }, []);
  const q = useDebounced(search.trim());
  const result = useApi(
    q.length >= 2
      ? "/workspace/search?" + params({ q, context: business })
      : null,
    { keepPreviousData: false },
  );
  const actions = [
    ...(options.length > 1 && can(user, P.orders.create)
      ? [["/commercial/orders/new", "Create Order"]]
      : []),
    ...(options.length > 1 &&
    can(user, P.sales.create) &&
    mayOpen(user, allPages["/commercial/direct-sales"], business)
      ? [["/commercial/direct-sales?create=1", "Record Direct Sale"]]
      : []),
    ...(options.length > 1 &&
    can(user, P.expenses.create) &&
    mayOpen(user, allPages["/finance/expenses"], business)
      ? [["/finance/expenses?create=1", "Add Expense"]]
      : []),
    ...(mayOpen(user, allPages["/workspace/my-work"], business)
      ? [["/workspace/my-work?work=assigned", "Open Assigned Work"]]
      : []),
  ];
  return (
    <Modal title="Search workspace" onClose={onClose}>
      <div className="modal-body erp-command">
        <Field label="Search by name, phone, order number or tracking">
          <input
            type="search"
            ref={field}
            value={search}
            maxLength={100}
            onChange={(event) => setSearch(event.target.value)}
          />
        </Field>
        {search.trim().length < 2 ? (
          actions.length > 0 && (
            <>
              <h3>Quick actions</h3>
              {actions.map(([to, label]) => (
                <Link key={to} to={to} onClick={onClose}>
                  {label}
                </Link>
              ))}
            </>
          )
        ) : q !== search.trim() || result.loading ? (
          <Loading />
        ) : (
          <>
            <ErrorBox error={result.error} />
            {result.data &&
              entities.map(
                ([key, label, to, render]) =>
                  result.data[key]?.length > 0 && (
                    <section key={key}>
                      <h3>{label}</h3>
                      {result.data[key].map((row) => (
                        <Link key={row._id} to={to(row)} onClick={onClose}>
                          {render(row)}
                        </Link>
                      ))}
                    </section>
                  ),
              )}
            {result.data &&
              !Object.values(result.data).some((rows) => rows.length) && (
                <p className="muted">
                  No matching records in this business context.
                </p>
              )}
          </>
        )}
      </div>
    </Modal>
  );
}
