import React, { useState, useEffect, lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, useNavigate, useLocation } from "react-router-dom";
import { ArrowUpRight, Command } from "lucide-react";
import { api, useApi, setActiveOrganization, setActiveCurrency } from "./api";
import {
  OrganizationContext,
  setCurrentOrganization,
  setPlatformAdmin,
} from "./app/providers/OrganizationContext";
import { Onboarding } from "./modules/platform/Onboarding";
const PlatformAdmin = lazy(() =>
  import("./modules/platform/PlatformAdmin").then((m) => ({ default: m.PlatformAdmin })),
);
import { ErrorBox, Loading, Field } from "./components";
import { WorkspaceLayout } from "./app/layouts/WorkspaceLayout";
import "./styles.css";
import "./modules/organization/organization.css";
// Design system last: tokens, shared components, then the application shell.
import "./app/theme/tokens.css";
import "./app/theme/components.css";
import "./app/layouts/workspace.css";

function Login({ reload }) {
  const profilePolicy = useApi('/auth/profile-policy');
  const [register, setRegister] = useState(false),
    [signup, setSignup] = useState(false),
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
      await api(signup ? "/auth/signup" : register ? "/auth/register" : "/auth/login", {
        method: "POST",
        body: signup ? { name, email, password } : {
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
        <div className="eyebrow">Business Operations Platform</div>
        <h1>{signup ? "Create your company account." : register ? "Join your workspace." : "Welcome back."}</h1>
        <p>
          {signup
            ? "Set up your organization in a few steps."
            : register
              ? "Create your account with an authorized registration key."
              : "Sign in to your business workspace."}
        </p>
        <ErrorBox error={error} />
        {signup && (
          <Field label="Your name">
            <input required minLength={2} value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
        )}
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
        <Field label="Password" hint={signup ? "At least 12 characters." : undefined}>
          <input
            type="password"
            minLength={signup ? 12 : undefined}
            autoComplete={signup ? "new-password" : "current-password"}
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        <button className="primary" disabled={busy}>
          {busy ? "Please wait…" : signup ? "Create account" : register ? "Register" : "Sign in"}
          <ArrowUpRight size={16} />
        </button>
        {!signup && (
          <button type="button" onClick={() => setRegister(!register)}>
            {register ? "Back to sign in" : "Register with an Auth Key"}
          </button>
        )}
        {!register && (
          <button type="button" onClick={() => setSignup(!signup)}>
            {signup ? "Back to sign in" : "Create a company account"}
          </button>
        )}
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
// Accepts an invitation link (/join?token=…) once the person is signed in.
function useInvitation(user, reload) {
  const location = useLocation();
  const navigate = useNavigate();
  const [error, setError] = useState("");
  const token = location.pathname === "/join" ? new URLSearchParams(location.search).get("token") : null;
  useEffect(() => {
    if (!user || !token) return;
    api("/organizations/invitations/accept", { method: "POST", body: { token } })
      .then((organization) => {
        setActiveOrganization(organization._id);
        navigate("/workspace", { replace: true });
        reload();
      })
      .catch((e) => setError(e.message));
  }, [user, token, navigate, reload]);
  return error;
}

function App() {
  const session = useApi("/auth/session");
  const navigate = useNavigate();
  const [platformView, setPlatformView] = useState(false);
  const [creating, setCreating] = useState(false);
  const data = session.data;
  const user = data?.user;
  const userId = user?._id;
  const organization = data?.organization || null;
  // Set before any child renders: every request of this render carries the
  // selected organization.
  setCurrentOrganization(organization);
  setPlatformAdmin(data?.platformAdmin);
  setActiveOrganization(organization?._id);
  setActiveCurrency(organization?.currency);
  const invitationError = useInvitation(user, session.reload);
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
  const logout = async () => {
    await api("/auth/logout", { method: "POST" });
    setActiveOrganization(null);
    session.reload();
  };
  if (!user) return <Login reload={session.reload} />;
  if (platformView || (!organization && data.platformAdmin && window.location.pathname.startsWith("/platform")))
    return (
      <Suspense fallback={<Loading />}>
        <PlatformAdmin standalone onBack={() => { setPlatformView(false); navigate("/workspace"); }} />
      </Suspense>
    );
  if (!organization || creating)
    return (
      <>
        <ErrorBox error={invitationError} />
        <Onboarding
          user={user}
          platformAdmin={data.platformAdmin}
          onPlatform={() => setPlatformView(true)}
          logout={logout}
          onCancel={organization ? () => setCreating(false) : undefined}
          onDone={(created) => {
            setCreating(false);
            setActiveOrganization(created._id);
            navigate("/workspace", { replace: true });
            session.reload();
          }}
        />
      </>
    );
  // The workspace remounts whenever the organization or the member's grants
  // change: component state, cached data, selections and pending requests of
  // the previous organization are discarded.
  const accessKey = JSON.stringify([
    organization._id, userId, user.role, ...[user.permissions, user.businessAccess, user.operationalRoles].map((values) => [...values || []].sort()),
  ]);
  const switchTo = async (organizationId) => {
    await api("/organizations/switch", { method: "POST", body: { organizationId } });
    setActiveOrganization(organizationId);
    navigate("/workspace", { replace: true });
    session.reload();
  };
  return (
    <OrganizationContext.Provider
      value={{ organization, organizations: data.organizations || [], platformAdmin: data.platformAdmin, support: data.support, switchTo, reload: session.reload, createOrganization: () => setCreating(true) }}
    >
      <ErrorBox error={invitationError} />
      <WorkspaceLayout key={accessKey} user={user} logout={logout} />
    </OrganizationContext.Provider>
  );
}
const TelegramMini = React.lazy(()=>import("./pages/TelegramMini"));
createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <BrowserRouter>
      <ErrorBoundary>
        {window.location.pathname.startsWith("/telegram/")?<React.Suspense fallback={null}><TelegramMini/></React.Suspense>:<App />}
      </ErrorBoundary>
    </BrowserRouter>
  </React.StrictMode>,
);
