import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  ArrowRight,
  BadgeDollarSign,
  ClipboardList,
  CornerDownLeft,
  ListChecks,
  Package,
  Plus,
  Receipt,
  Search,
  ShoppingBag,
  User,
  Users,
} from "lucide-react";
import { P, can, useUser } from "../../access";
import { params, useApi, useDebounced } from "../../api";
import { ErrorBox, Loading, Modal } from "../../components";
import { useBusiness } from "../providers/BusinessContext";
import { allPages, mayOpen } from "./sections";

const entities = [
  [
    "orders",
    "Orders",
    ShoppingBag,
    (row) => `/commercial/orders/${row._id}`,
    (row) =>
      `${row.orderNumber} · ${row.label}${row.tracking ? ` · ${row.tracking}` : ""}`,
  ],
  [
    "customers",
    "Customers",
    Users,
    (row) => `/commercial/customers?id=${row._id}`,
    (row) => `${row.name} · ${row.phoneA}`,
  ],
  [
    "products",
    "Products",
    Package,
    (row) => `/catalog/products?id=${row._id}`,
    (row) => row.name,
  ],
  [
    "plans",
    "Subscription Plans",
    ClipboardList,
    (row) => `/catalog/plans?id=${row._id}`,
    (row) => row.name,
  ],
  [
    "employees",
    "Employees",
    User,
    (row) => `/organization/employees?id=${row._id}`,
    (row) => row.name,
  ],
];

const normalize = (value) =>
  String(value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");

// Command menu (Ctrl/⌘ K): go to any permitted page, run a frequent action,
// or open an order, customer or catalog record. Arrow keys move between
// results; Enter opens the focused one.
export function CommandMenu({ onClose }) {
  const user = useUser();
  const { business, options } = useBusiness();
  const [search, setSearch] = useState("");
  const field = useRef(null);
  const results = useRef(null);
  useEffect(() => {
    field.current?.focus();
  }, []);
  const term = normalize(search.trim());
  const q = useDebounced(search.trim());
  const result = useApi(
    q.length >= 2
      ? "/workspace/search?" + params({ q, context: business })
      : null,
    { keepPreviousData: false },
  );
  const actions = [
    ...(options.length > 1 && can(user, P.orders.create)
      ? [["/commercial/orders/new", "Create order", Plus]]
      : []),
    ...(options.length > 1 &&
    can(user, P.sales.create) &&
    mayOpen(user, allPages["/commercial/direct-sales"], business)
      ? [["/commercial/direct-sales?create=1", "Record direct sale", BadgeDollarSign]]
      : []),
    ...(options.length > 1 &&
    can(user, P.expenses.create) &&
    mayOpen(user, allPages["/finance/expenses"], business)
      ? [["/finance/expenses?create=1", "Add expense", Receipt]]
      : []),
    ...(mayOpen(user, allPages["/workspace/my-work"], business)
      ? [["/workspace/my-work?work=assigned", "Open assigned work", ListChecks]]
      : []),
  ];
  const pages = Object.values(allPages).filter((page) =>
    mayOpen(user, page, business),
  );
  const matchingPages = term
    ? pages.filter((page) =>
        normalize(`${page.label} ${page.group} ${page.keywords || ""}`).includes(term),
      )
    : [];
  const matchingActions = term
    ? actions.filter(([, label]) => normalize(label).includes(term))
    : actions;

  function onKeyDown(event) {
    if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
    const links = [...(results.current?.querySelectorAll("a") || [])];
    if (!links.length) return;
    event.preventDefault();
    const index = links.indexOf(document.activeElement);
    if (event.key === "ArrowDown")
      links[index < 0 ? 0 : (index + 1) % links.length].focus();
    else if (index <= 0) field.current.focus();
    else links[index - 1].focus();
  }

  const recordsPending = term.length >= 2 && (q !== search.trim() || result.loading);
  const records =
    result.data &&
    entities.filter(([key]) => result.data[key]?.length > 0);
  const nothing =
    term.length >= 2 &&
    !recordsPending &&
    result.data &&
    !records.length &&
    !matchingPages.length &&
    !matchingActions.length;

  return (
    <Modal title="Search workspace" onClose={onClose} className="erp-command-dialog">
      <div className="modal-body erp-command" onKeyDown={onKeyDown}>
        <div className="erp-command-search">
          <Search size={18} aria-hidden="true" />
          <input
            type="search"
            ref={field}
            value={search}
            maxLength={100}
            aria-label="Search by page, name, phone, order number or tracking"
            placeholder="Search pages, orders, customers, phone or tracking"
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                const first = results.current?.querySelector("a");
                if (first) {
                  event.preventDefault();
                  first.click();
                }
              }
            }}
          />
        </div>
        <div className="erp-command-results" ref={results}>
          {matchingActions.length > 0 && (
            <section>
              <h3>{term ? "Actions" : "Quick actions"}</h3>
              {matchingActions.map(([to, label, Icon]) => (
                <Link key={to} to={to} onClick={onClose}>
                  <Icon size={16} aria-hidden="true" />
                  {label}
                </Link>
              ))}
            </section>
          )}
          {matchingPages.length > 0 && (
            <section>
              <h3>Pages</h3>
              {matchingPages.slice(0, 8).map((page) => {
                const Icon = page.icon;
                return (
                  <Link key={page.path} to={page.path} onClick={onClose}>
                    <Icon size={16} aria-hidden="true" />
                    {page.label}
                    <small>{page.group}</small>
                  </Link>
                );
              })}
            </section>
          )}
          {!term && (
            <p className="muted">
              Type a page name, or at least two characters to search orders,
              customers and catalog records in this business context.
            </p>
          )}
          {recordsPending && <Loading />}
          {term.length >= 2 && !recordsPending && (
            <>
              <ErrorBox error={result.error} />
              {records?.map(([key, label, Icon, to, render]) => (
                <section key={key}>
                  <h3>{label}</h3>
                  {result.data[key].map((row) => (
                    <Link key={row._id} to={to(row)} onClick={onClose}>
                      <Icon size={16} aria-hidden="true" />
                      {render(row)}
                      <ArrowRight size={14} aria-hidden="true" style={{ marginInlineStart: "auto" }} />
                    </Link>
                  ))}
                </section>
              ))}
              {nothing && (
                <p className="muted">
                  No matching records in this business context.
                </p>
              )}
            </>
          )}
        </div>
        <div className="erp-command-foot" aria-hidden="true">
          <span>↑ ↓ to move</span>
          <span>
            <CornerDownLeft size={12} /> to open
          </span>
          <span>Esc to close</span>
        </div>
      </div>
    </Modal>
  );
}
