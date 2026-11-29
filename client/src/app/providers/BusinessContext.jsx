import { createContext, useContext, useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { BUSINESSES } from "../../../../shared/permissions.js";
import { hasBusinessAccess } from "../../access";

export const BusinessContext = createContext(null);
export const useBusiness = () => useContext(BusinessContext);
export const businessLabels = {
  ALL: "All authorized businesses",
  LOGIX: "Logix",
  TAMQO: "Tamqo",
};

export function BusinessProvider({ user, children }) {
  const location = useLocation();
  const navigate = useNavigate();
  const key = `erp.business.${user._id}`;
  const [saved, setSaved] = useState(() => localStorage.getItem(key));
  const options = [
    "ALL",
    ...BUSINESSES.filter((business) => hasBusinessAccess(user, business)),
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
