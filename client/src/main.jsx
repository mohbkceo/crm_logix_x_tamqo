import React, { useState, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { ArrowUpRight, Command } from "lucide-react";
import { api, useApi } from "./api";
import { ErrorBox, Loading, Field } from "./components";
import { WorkspaceLayout } from "./app/layouts/WorkspaceLayout";
import "./styles.css";
import "./app/layouts/workspace.css";

function Login({ reload }) {
  const profilePolicy = useApi('/auth/profile-policy');
  const [register, setRegister] = useState(false),
    [name, setName] = useState("");
  const [email, setEmail] = useState(""),
    [password, setPassword] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const key = e.currentTarget.elements.registrationKey?.value;
      if (e.currentTarget.elements.registrationKey)
        e.currentTarget.elements.registrationKey.value = "";
      await api(register ? "/auth/register" : "/auth/login", {
        method: "POST",
        body: {
          email,
          password,
          ...(register ? { name, registrationKey: key, whatsappPhone: e.currentTarget.elements.whatsappPhone?.value || '', ...(e.currentTarget.elements.requestedOperationalRole?.value ? { requestedOperationalRole: e.currentTarget.elements.requestedOperationalRole.value } : {}) } : {}),
        },
      });
      reload();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="login">
      <form className="panel" onSubmit={submit} aria-busy={busy}>
        <div className="brand-symbol">
          <Command />
        </div>
        <div className="eyebrow">TAMQO × LOGIX</div>
        <h1>{register ? "Join your workspace." : "Welcome back."}</h1>
        <p>
          {register
            ? "Create your account with an authorized registration key."
            : "Sign in to your business workspace."}
        </p>
        <ErrorBox error={error} />
        {register && (
          <>
            <Field label="Name">
              <input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </Field>
            <Field label="Registration Auth Key">
              <input
                required
                type="password"
                name="registrationKey"
                autoComplete="off"
              />
            </Field>
            <Field label="WhatsApp phone"><input name="whatsappPhone" type="tel" autoComplete="tel" required={profilePolicy.data?.requireWhatsApp} placeholder="0550123456 or +213550123456" /></Field>
            <Field label="Requested operational role"><select name="requestedOperationalRole"><option value="">No request</option>{profilePolicy.data?.operationalRoles.map(r => <option key={r.code} value={r.code}>{r.label}</option>)}</select></Field>
            <small>An administrator must authorize your role and permissions.</small>
          </>
        )}
        <Field label="Email">
          <input
            type="email"
            autoComplete="username"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </Field>
        <Field label="Password">
          <input
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        <button className="primary" disabled={busy}>
          {busy ? "Please wait…" : register ? "Register" : "Sign in"}
          <ArrowUpRight size={16} />
        </button>
        <button type="button" onClick={() => setRegister(!register)}>
          {register ? "Back to sign in" : "Register with an Auth Key"}
        </button>
      </form>
    </div>
  );
}
class ErrorBoundary extends React.Component {
  state = { error: false };
  static getDerivedStateFromError() {
    return { error: true };
  }
  render() {
    return this.state.error ? (
      <div className="fatal">
        <h1>This view could not be loaded.</h1>
        <p>Your saved records are safe. Reload the workspace to try again.</p>
        <button className="primary" onClick={() => window.location.reload()}>
          Reload workspace
        </button>
      </div>
    ) : (
      this.props.children
    );
  }
}
function App() {
  const session = useApi("/auth/session");
  const user = session.data?.user;
  const userId = user?._id;
  useEffect(() => {
    if (!userId) return;
    const refresh = () => {
      if (!document.hidden) session.reload();
    };
    const interval = window.setInterval(refresh, 15000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [userId, session.reload]);
  if (session.loading && !session.data) return <Loading />;
  if (session.error)
    return (
      <div className="fatal">
        <h1>Workspace unavailable</h1>
        <ErrorBox error={session.error} />
        <p>Check that the API and MongoDB are running.</p>
        <button onClick={session.reload}>Retry connection</button>
      </div>
    );
  const accessKey = user && JSON.stringify([
    userId, user.role, ...[user.permissions, user.businessAccess, user.operationalRoles].map((values) => [...values || []].sort()),
  ]);
  return user ? (
    <WorkspaceLayout key={accessKey}
      user={user}
      logout={async () => {
        await api("/auth/logout", { method: "POST" });
        session.reload();
      }}
    />
  ) : (
    <Login reload={session.reload} />
  );
}
const Platform = React.lazy(() => import("./platform/Platform.jsx"));
createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <BrowserRouter>
      <ErrorBoundary>
        {window.location.pathname === "/platform" ? <React.Suspense fallback={<Loading />}><Platform /></React.Suspense> : <App />}
      </ErrorBoundary>
    </BrowserRouter>
  </React.StrictMode>,
);
