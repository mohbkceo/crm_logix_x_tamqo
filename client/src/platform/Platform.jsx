import { useState, useEffect } from "react";
import { api, useApi } from "../api";
import {
  templates,
  modules,
  types,
  roles,
  permissions,
  milestones,
  channelTypes,
} from "../../../shared/platform.js";
import "./platform.css";

const root = "/platform";
const link = (id) => "/platform" + (id ? "?org=" + encodeURIComponent(id) : "");
const send = (url, body, method = "POST") => api(root + url, { method, body });
function Form({ children, label, submit }) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        const form = e.currentTarget;
        setBusy(true);
        setError("");
        try {
          const values = new FormData(form);
          await submit(Object.fromEntries(values), values);
          form.reset();
        } catch (err) {
          setError(err.message);
        } finally {
          setBusy(false);
        }
      }}
    >
      {children}
      {error && <p role="alert">{error}</p>}
      <button className="primary" disabled={busy}>
        {busy ? "Saving…" : label}
      </button>
    </form>
  );
}
function Input({ label, name, ...props }) {
  return (
    <label>
      {label}
      <input name={name} required {...props} />
    </label>
  );
}
function Select({ label, name, options, ...props }) {
  return (
    <label>
      {label}
      <select name={name} required {...props}>
        {options.map((opt) => (
          <option key={opt._id ?? opt} value={opt._id ?? opt}>
            {opt.name ?? opt}
          </option>
        ))}
      </select>
    </label>
  );
}
function Checks({ values, defaults = [], name }) {
  return (
    <div className="choices">
      {values.map((key) => (
        <label key={key}>
          <input
            type="checkbox"
            value={key}
            name={name}
            defaultChecked={defaults.includes(key)}
          />
          {key}
        </label>
      ))}
    </div>
  );
}
function SignIn() {
  const [signup, setSignup] = useState(false);
  return (
    <section className="gateway">
      <small>BUSINESS OPERATIONS</small>
      <h1>{signup ? "Create your account" : "Sign in"}</h1>
      <Form
        label={signup ? "Register" : "Continue"}
        submit={async (body) => {
          await send(signup ? "/register" : "/login", body);
          location.replace(link());
        }}
      >
        {signup && <Input name="name" label="Full name" />}
        <Input type="email" name="email" label="Email" />
        <Input
          type="password"
          name="password"
          label="Password"
          minLength={12}
        />
      </Form>
      <button onClick={() => setSignup(!signup)}>
        {signup ? "Back to sign in" : "Create an account"}
      </button>
      <a href="/">Employee workspace</a>
    </section>
  );
}
function Setup() {
  const [template, setTemplate] = useState("Ecommerce");
  return (
    <section className="gateway">
      <h1>New organization</h1>
      <Form
        label="Enter workspace"
        submit={async ({ name, template, currency }, data) => {
          const org = await send("/organizations", {
            name,
            template,
            currency,
            modules: data.getAll("modules"),
          });
          location.assign(link(org._id));
        }}
      >
        <Input name="name" label="Organization name" />
        <Input
          name="currency"
          label="Currency code"
          pattern="[A-Z]{3}"
          defaultValue="DZD"
        />
        <Select
          label="Business model"
          name="template"
          options={Object.keys(templates)}
          onChange={(e) => setTemplate(e.target.value)}
        />
        <strong>Recommended modules</strong>
        <Checks
          key={template}
          values={modules}
          defaults={templates[template]}
          name="modules"
        />
      </Form>
      <details>
        <summary>Join with an invitation</summary>
        <Form
          label="Join organization"
          submit={async (body) => {
            const member = await send("/accept", body);
            location.assign(link(member.organizationId));
          }}
        >
          <Input name="token" label="Invitation code" />
        </Form>
      </details>
    </section>
  );
}
function Records({ rows, render }) {
  if (!rows?.length) return <p>No records yet.</p>;
  return (
    <div>
      {rows.map((row) => (
        <article key={row._id}>{render ? render(row) : row.name}</article>
      ))}
    </div>
  );
}
function WorkflowForm({ save }) {
  const [count, setCount] = useState(2);
  return (
    <Form
      label="Publish version"
      submit={(v, d) =>
        save({
          name: v.name,
          types: d.getAll("types"),
          stages: Array.from({ length: count }, (_, i) => ({
            name: v["stage" + i],
            milestone: v["step" + i],
            next: i === count - 1 ? [] : [v["stage" + (i + 1)]],
          })),
        })
      }
    >
      <Input label="Workflow name" name="name" />
      <Checks name="types" values={types} defaults={types} />
      {Array.from({ length: count }, (_, i) => (
        <div className="pair" key={i}>
          <Input name={"stage" + i} label={"Stage " + (i + 1)} />
          <Select
            name={"step" + i}
            label="Milestone"
            options={i ? milestones.slice(1) : ["new"]}
            defaultValue={i ? "completed" : "new"}
          />
        </div>
      ))}
      <button
        type="button"
        disabled={count >= 30}
        onClick={() => setCount(count + 1)}
      >
        Add stage
      </button>
    </Form>
  );
}
function Products({ save, brands, flows, products, enabled }) {
  const [kind, setKind] = useState("physical");
  return (
    <Form
      label="Add product"
      submit={(v, data) =>
        save({
          name: v.name,
          sku: v.sku,
          brandId: v.brandId,
          kind,
          price: Number(v.price),
          cost: v.cost ? Number(v.cost) : undefined,
          workflowId: v.flow || undefined,
          subscription:
            kind === "subscription"
              ? { durationDays: Number(v.days), renewable: true }
              : undefined,
          components: data.getAll("components"),
        })
      }
    >
      <Select label="Brand" name="brandId" options={brands} />
      <Select
        label="Product type"
        name="kind"
        options={types.filter(
          (t) => t !== "subscription" || enabled.includes("subscriptions"),
        )}
        value={kind}
        onChange={(e) => setKind(e.target.value)}
      />
      <Input label="Product name" name="name" />
      <Input label="SKU" name="sku" />
      <Input label="Price in minor units" name="price" type="number" min="0" />
      <Input
        label="Cost in minor units"
        name="cost"
        type="number"
        min="0"
        required={false}
      />
      {kind === "subscription" && (
        <Input label="Duration in days" name="days" type="number" min="1" />
      )}
      {kind === "bundle" && (
        <label>
          Components
          <select name="components" multiple required>
            {products
              .filter((p) => p.kind !== "bundle")
              .map((p) => (
                <option key={p._id} value={p._id}>
                  {p.name}
                </option>
              ))}
          </select>
        </label>
      )}
      <label>
        Workflow
        <select name="flow">
          <option value="">Standard fulfillment</option>
          {flows
            .filter((f) => f.types.includes(kind))
            .map((f) => (
              <option key={f._id} value={f._id}>
                {f.name} v{f.version}
              </option>
            ))}
        </select>
      </label>
    </Form>
  );
}
function NewOrder({ products, save }) {
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [count, setCount] = useState(1);
  return (
    <Form
      label="Create order"
      submit={async (v) => {
        await save({
          key,
          customer: { name: v.name, phone: v.phone },
          address: v.address || undefined,
          items: Array.from({ length: count }, (_, i) => ({
            productId: v["product" + i],
            quantity: Number(v["quantity" + i]),
          })),
        });
        setKey(crypto.randomUUID());
        setCount(1);
      }}
    >
      <Input name="name" label="Customer" />
      <Input name="phone" label="Phone" />
      {Array.from({ length: count }, (_, i) => (
        <div className="pair" key={i}>
          <Select
            name={"product" + i}
            label="Product"
            options={products.filter((p) => p.active)}
          />
          <Input
            name={"quantity" + i}
            label="Quantity"
            type="number"
            min="1"
            defaultValue="1"
          />
        </div>
      ))}
      <button type="button" onClick={() => setCount(count + 1)}>
        Add item
      </button>
      <Input name="address" label="Shipping address" required={false} />
    </Form>
  );
}
function OrderRow({ order: o, can, flows, save }) {
  const act = (action, body = {}) => save({ revision: o.__v, action, ...body });
  return (
    <>
      <strong>
        {o.customer.name} · {o.pricing.total} {o.currency} minor units
      </strong>
      <p>
        {o.commercialStatus} · {o.paymentStatus} · {o.fulfillmentStatus}
      </p>
      {o.items.map((item, i) => {
        const flow = flows.find((f) => f._id === item.product.workflowId);
        const stage = flow?.stages.find((s) => s.name === item.stage);
        return (
          <div key={i}>
            {item.quantity} × {item.product.name} {item.stage} {item.activation}
            {can("fulfill") &&
              o.commercialStatus === "open" &&
              item.fulfillment !== "completed" &&
              (
                stage?.next ?? (item.product.workflowId ? [] : ["Complete"])
              ).map((target) => {
                const step = flow?.stages.find((s) => s.name === target);
                return (
                  <Form
                    key={target}
                    label={target}
                    submit={(v) =>
                      act("advance", {
                        index: i,
                        target,
                        proof: v.proof,
                        approved: !!v.approved,
                        fields: step?.required.map((key, j) => ({
                          key,
                          value: v["f" + j],
                        })),
                      })
                    }
                  >
                    {step?.proof && (
                      <Input name="proof" label="Proof URL" type="url" />
                    )}
                    {step?.approval && (
                      <Input name="approved" type="checkbox" label="Approve" />
                    )}
                    {step?.required.map((key, j) => (
                      <Input key={key} name={"f" + j} label={key} />
                    ))}
                  </Form>
                );
              })}
          </div>
        );
      })}
      {can("confirm") && o.commercialStatus === "lead" && (
        <Form label="Confirm" submit={() => act("confirm")} />
      )}
      {can("finance") && ["completed", "open"].includes(o.commercialStatus) && (
        <Form
          label="Record transaction"
          submit={(v) =>
            act(v.action, { method: v.method, amount: Number(v.amount) })
          }
        >
          <Select label="Type" name="action" options={["pay", "refund"]} />
          <Select
            label="Method"
            name="method"
            options={["cash", "online", "cod"]}
          />
          <Input
            label="Amount in minor units"
            name="amount"
            type="number"
            min="1"
          />
        </Form>
      )}
      {can("orders.write") && ["lead", "open"].includes(o.commercialStatus) && (
        <Form label="Cancel order" submit={() => act("cancel")} />
      )}
    </>
  );
}
function Workspace({ base, ctx }) {
  const can = (p) => ctx.permissions.includes(p);
  const [section, setSection] = useState("Overview"),
    [secret, setSecret] = useState(""),
    [brand, setBrand] = useState("");
  const pages = [
    ["Overview"],
    ["Orders", "orders"],
    ...(ctx.orderScope === "organization" ? [["Customers", "orders"]] : []),
    ["Products", "catalog"],
    ["Workflows", "catalog"],
    ...(ctx.orderScope === "organization"
      ? [
          ["Finance", "finance"],
          ["Expenses", "finance"],
        ]
      : []),
    ["Connections", "settings"],
    ...(ctx.enabled.includes("automations")
      ? [
          ["Rules", "settings"],
          ["Jobs", "settings"],
        ]
      : []),
    ["Channels", "channels"],
    ["Members", "members"],
    ["Roles", "members"],
    ["Brands", "settings"],
    ["Locations", "settings"],
    ["Teams", "members"],
    ["Modules", "settings"],
    ["Activity", "audit"],
  ].filter(([, p]) => !p || can(p));
  const path = "/" + section.toLowerCase();
  const read = (p) => root + base + p;
  const brands = useApi(read("/brands")),
    products = useApi(can("catalog") ? read("/products") : null),
    flows = useApi(
      can("catalog") || can("fulfill") || can("settings")
        ? read("/workflows")
        : null,
    ),
    custom = useApi(can("members") ? read("/roles") : null);
  const connections = useApi(can("settings") ? read("/connections") : null);
  const list = useApi(
    ["Overview", "Modules"].includes(section) ? null : read(path),
    { keepPreviousData: false },
  );
  const save = async (body, url = path) => {
    setSecret("");
    const result = await send(
      base + url,
      body,
      url === "/modules" ? "PUT" : "POST",
    );
    if (url === "/modules") location.reload();
    if (result.token || result.key) setSecret(result.token || result.key);
    list.reload();
    connections.reload();
    brands.reload();
    products.reload();
    flows.reload();
    custom.reload();
  };
  const all = products.data || [],
    definitions = flows.data || [];
  const org = ctx.organization;
  return (
    <div className="desk">
      <aside>
        {pages.map(([page]) => (
          <button
            aria-current={page === section}
            key={page}
            onClick={() => {
              setSection(page);
              setSecret("");
              setBrand("");
            }}
          >
            {page}
          </button>
        ))}
      </aside>
      <section key={section}>
        <small>
          {org.name} / {ctx.member.role}
        </small>
        <h1>{section}</h1>
        {section === "Overview" && (
          <>
            <h2>{org.name}</h2>
            <p>
              {org.template} · {org.currency}
            </p>
            <h3>Enabled modules</h3>
            <p>{ctx.enabled.join(", ") || "Core only"}</p>
            <h3>Brands</h3>
            <Records rows={brands.data} />
          </>
        )}
        {["Brands", "Teams", "Locations"].includes(section) && (
          <Form label="Create" submit={saveOne}>
            <Input name="name" label="Name" />
          </Form>
        )}
        {section === "Products" && can("catalog.write") && (
          <Products
            brands={brands.data || []}
            enabled={ctx.enabled}
            products={all}
            flows={definitions}
            save={save}
          />
        )}
        {section === "Workflows" && can("settings") && (
          <WorkflowForm save={save} />
        )}
        {section === "Orders" && can("orders.write") && can("catalog") && (
          <NewOrder products={all} save={save} />
        )}
        {section === "Modules" && (
          <Form
            label="Save modules"
            submit={(_, d) => save(d.getAll("modules"))}
          >
            <Checks
              values={org.entitlements}
              defaults={ctx.enabled}
              name="modules"
            />
          </Form>
        )}
        {section === "Members" &&
          ["Owner", "Administrator"].includes(ctx.member.role) && (
            <Form
              label="Generate invitation"
              submit={(v) => save(v, "/invite")}
            >
              <Input label="Member email" name="email" type="email" />
              <Select
                label="Role"
                name="role"
                options={[
                  ...Object.keys(roles).slice(1),
                  ...(custom.data || []),
                ]}
              />
            </Form>
          )}
        {section === "Roles" && ctx.member.role === "Owner" && (
          <Form
            label="Create role"
            submit={(v, d) =>
              save({
                name: v.name,
                scope: v.scope,
                brandIds: v.scope === "brand" ? d.getAll("brandIds") : [],
                permissions: d.getAll("permissions"),
              })
            }
          >
            <Input label="Role name" name="name" />
            <Select
              name="scope"
              label="Order access"
              options={["organization", "own", "assigned", "team", "brand"]}
            />
            <label>
              Brands for brand access
              <select multiple name="brandIds">
                {brands.data?.map((b) => (
                  <option key={b._id} value={b._id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </label>
            <Checks values={permissions} name="permissions" />
          </Form>
        )}
        {section === "Channels" && (
          <Form
            label="Connect channel"
            submit={(v) =>
              save({
                name: v.name,
                kind: v.kind,
                confirmation: !!v.confirmation,
                mappings: v.code
                  ? [{ code: v.code, productId: v.productId }]
                  : [],
              })
            }
          >
            <Input label="Channel name" name="name" />
            <Select label="Source" name="kind" options={channelTypes} />
            <Input label="External item code" name="code" required={false} />
            <Select
              label="Product"
              name="productId"
              options={all}
              required={false}
            />
            {ctx.enabled.includes("confirmation") && (
              <Input
                type="checkbox"
                name="confirmation"
                label="Require confirmation"
                required={false}
              />
            )}
          </Form>
        )}
        {secret && (
          <p role="status">
            Copy this private code now. It will only appear once.{" "}
            <code>{secret}</code>
          </p>
        )}
        {list.error && <p role="alert">{list.error}</p>}
        {["Products", "Orders"].includes(section) && (
          <label>
            Filter by brand
            <select value={brand} onChange={(e) => setBrand(e.target.value)}>
              <option value="">All brands</option>
              {brands.data?.map((b) => (
                <option key={b._id} value={b._id}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {section === "Expenses" && (
          <Form
            label="Record expense"
            submit={(v) =>
              save({ ...v, key: crypto.randomUUID(), amount: Number(v.amount) })
            }
          >
            <Input label="Expense title" name="title" />
            <Input
              name="amount"
              label="Amount in minor units"
              min="1"
              type="number"
            />
          </Form>
        )}
        {section === "Connections" && (
          <Form label="Connect Telegram" submit={saveOne}>
            <Input name="name" label="Connection name" />
            <Input
              type="password"
              name="token"
              label="Bot token"
              autoComplete="off"
            />
            <Input name="chat" label="Chat ID" />
          </Form>
        )}
        {section === "Rules" && (
          <Form
            label="Enable notification"
            submit={(v) => save({ ...v, action: "telegram" })}
          >
            <Select
              name="connectionId"
              label="Verified bot"
              options={(connections.data || []).filter((c) => c.verifiedAt)}
            />
            <Select
              name="trigger"
              label="Event"
              options={[
                "order.created",
                "order.confirmed",
                "order.cancelled",
                "order.refunded",
                "payment.received",
                "workflow.stage.changed",
                "fulfillment.completed",
                "subscription.activated",
                "subscription.expired",
              ]}
            />
            <Select
              name="source"
              label="Source"
              options={["all", ...channelTypes]}
            />
          </Form>
        )}
        {section === "Finance" && (
          <p>
            All amounts are in minor units. Revenue includes completed orders
            only. Operating result requires a cost for each item.
          </p>
        )}
        {section === "Finance" &&
          list.data &&
          Object.entries(list.data).map(([key, value]) => (
            <article key={key}>
              {key} · {value}
            </article>
          ))}
        {list.loading ? (
          <p>Loading…</p>
        ) : (
          Array.isArray(list.data) && (
            <Records
              rows={list.data.filter(
                (row) =>
                  !brand ||
                  row.brandId === brand ||
                  row.items?.some((i) => i.product.brandId === brand),
              )}
              render={(row) => {
                if (section === "Orders")
                  return (
                    <OrderRow
                      order={row}
                      can={can}
                      flows={definitions}
                      save={(body) => save(body, path + "/" + row._id)}
                    />
                  );
                if (
                  section === "Members" &&
                  ctx.member.role === "Owner" &&
                  row.role !== "Owner"
                )
                  return (
                    <>
                      {row.name}
                      <Form
                        label="Update access"
                        submit={async (v) => {
                          await send(
                            base + "/members/" + row._id,
                            { role: v.role, disabled: v.status === "Disabled" },
                            "PATCH",
                          );
                          list.reload();
                        }}
                      >
                        <Select
                          name="role"
                          label="Role"
                          defaultValue={row.role}
                          options={[
                            ...Object.keys(roles).slice(1),
                            ...(custom.data || []),
                          ]}
                        />
                        <Select
                          name="status"
                          label="Access"
                          defaultValue={row.disabled ? "Disabled" : "Active"}
                          options={["Active", "Disabled"]}
                        />
                      </Form>
                    </>
                  );
                if (section === "Connections")
                  return (
                    <>
                      {row.name} · {row.verifiedAt ? "Verified" : "Unverified"}
                      <Form
                        label="Test bot token"
                        submit={() =>
                          save({}, "/connections/" + row._id + "/test")
                        }
                      />
                    </>
                  );
                if (section === "Rules")
                  return row.trigger + " · " + row.source + " → " + row.action;
                if (section === "Jobs")
                  return (
                    row.type +
                    " · " +
                    row.status +
                    " · attempts " +
                    row.attempts
                  );
                if (section === "Expenses")
                  return row.title + " · " + row.amount + " minor units";
                if (section === "Activity")
                  return (
                    row.action +
                    " · " +
                    new Date(row.createdAt).toLocaleString()
                  );
                if (section === "Products")
                  return (
                    row.name +
                    " · " +
                    row.sku +
                    " · " +
                    row.price +
                    " " +
                    row.currency +
                    " minor units"
                  );
                if (section === "Workflows")
                  return (
                    row.name +
                    " v" +
                    row.version +
                    " · " +
                    row.stages.map((s) => s.name).join(" → ")
                  );
                return [row.name, row.normalizedPhone, row.role, row.kind]
                  .filter(Boolean)
                  .join(" · ");
              }}
            />
          )
        )}
      </section>
    </div>
  );
  function saveOne(body) {
    return save(body);
  }
}
function Administration() {
  const state = useApi(root + "/admin");
  if (!state.data) return <p>{state.error || "Loading…"}</p>;
  const { health, organizations, accounts, usage, audit, jobs } = state.data;
  return (
    <section>
      <a href="/platform">Back to workspaces</a>
      <h1>Platform administration</h1>
      <p>
        Database {health} · {accounts.length} accounts
      </p>
      <h2>Organizations</h2>
      <Records
        rows={organizations}
        render={(org) => (
          <>
            <strong>{org.name}</strong> ·{" "}
            {usage.find((u) => u._id === org._id)?.members || 0} members
            <Form
              label="Update organization"
              submit={async (v, d) => {
                await send(
                  "/admin/" + org._id,
                  {
                    plan: v.plan,
                    status: v.status,
                    entitlements: d.getAll("entitlements"),
                  },
                  "PATCH",
                );
                state.reload();
              }}
            >
              <Input name="plan" label="Plan" defaultValue={org.plan} />
              <Select
                name="status"
                label="Status"
                options={["active", "suspended"]}
                defaultValue={org.status}
              />
              <Checks
                name="entitlements"
                values={modules}
                defaults={org.entitlements}
              />
            </Form>
          </>
        )}
      />
      <h2>Automation jobs</h2>
      <Records rows={jobs} render={(j) => j._id + " · " + j.count} />
      <h2>Accounts</h2>
      <Records rows={accounts} />
      <h2>Security events</h2>
      <Records
        rows={audit}
        render={(entry) =>
          entry.action +
          " · " +
          entry.actorId +
          " · " +
          new Date(entry.createdAt).toLocaleString()
        }
      />
    </section>
  );
}
export default function Platform() {
  useEffect(() => {
    const restore = (e) => {
      if (e.persisted) location.reload();
    };
    window.addEventListener("pageshow", restore);
    return () => window.removeEventListener("pageshow", restore);
  }, []);
  const org = new URLSearchParams(location.search).get("org");
  const me = useApi(root + "/me");
  const base = org ? "/organizations/" + encodeURIComponent(org) : null;
  const ctx = useApi(base && me.data ? root + base : null);
  return (
    <main className="platform">
      {me.loading ? (
        <p>Loading…</p>
      ) : !me.data ? (
        <SignIn />
      ) : (
        <>
          <header>
            <strong>Workspace</strong>
            {me.data.isAdmin && (
              <a href="/platform?admin">Platform administration</a>
            )}
            <select
              aria-label="Organization"
              value={org || ""}
              onChange={(e) => location.assign(link(e.target.value))}
            >
              <option value="">Create or join</option>
              {me.data.organizations.map((o) => (
                <option key={o._id} value={o._id}>
                  {o.name}
                </option>
              ))}
            </select>
            <button
              onClick={async () => {
                await send("/logout");
                location.replace(link());
              }}
            >
              Sign out
            </button>
          </header>
          {me.data.isAdmin &&
          new URLSearchParams(location.search).has("admin") ? (
            <Administration />
          ) : !org ? (
            <Setup />
          ) : ctx.error ? (
            <p role="alert">{ctx.error}</p>
          ) : ctx.data ? (
            <Workspace key={org} ctx={ctx.data} base={base} />
          ) : (
            <p>Loading…</p>
          )}
        </>
      )}
    </main>
  );
}
