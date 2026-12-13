import { createContext, useContext, useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { organizationBrands, brandLabel, currentOrganization } from "./OrganizationContext";
import { hasBusinessAccess } from "../../access";

export const BusinessContext = createContext(null);
export const useBusiness = () => useContext(BusinessContext);
// Labels of the current organization's brand contexts (Logix / Tamqo in
// the legacy workspace).
export const businessLabels = new Proxy(
  {},
  { get: (_target, key) => (typeof key === "string" ? brandLabel(key) : undefined) },
);

export function BusinessProvider({ user, children }) {
  const location = useLocation();
  const navigate = useNavigate();
  // Brand context is remembered per organization.
  const key = `erp.business.${currentOrganization()?._id || "legacy"}.${user._id}`;
  const [saved, setSaved] = useState(() => localStorage.getItem(key));
  const options = [
    "ALL",
    ...organizationBrands().filter((business) => hasBusinessAccess(user, business)),
  ];
  const requested = new URLSearchParams(location.search).get("context");
  const business =
    [requested, saved].find((value) => options.includes(value)) || "ALL";
  useEffect(() => {
    if (!requested || requested !== business) return;
    localStorage.setItem(key, business);
    setSaved(business);
  }, [business, key, requested]);
  function select(next, path = location.pathname) {
    setSaved(next);
    localStorage.setItem(key, next);
    const search =
      path === location.pathname
        ? new URLSearchParams(location.search)
        : new URLSearchParams();
    search.set("context", next);
    navigate(
      { pathname: path, search: search.toString(), hash: location.hash },
      { state: location.state },
    );
  }
  return (
    <BusinessContext.Provider value={{ business, options, select }}>
      {children}
    </BusinessContext.Provider>
  );
}
