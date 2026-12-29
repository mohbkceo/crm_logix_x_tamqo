import {
  useEffect,
  useState,
  useCallback,
  createContext,
  useContext,
} from "react";
// The organization every request runs in. Set from the signed-in session;
// the server validates it against the account's memberships.
let activeOrganization = null;
// Only the dedicated Mini App entry point opts in. Never persist init data.
let telegramInit = "";
export function setTelegramInit(raw){telegramInit=raw}
export const setActiveOrganization = (id) => {
  activeOrganization = id ? String(id) : null;
};
export const getActiveOrganization = () => activeOrganization;

// A response that belongs to an organization other than the one selected
// now (the user switched while it was in flight) is discarded.
export class StaleOrganizationError extends Error {
  constructor() {
    super("The workspace changed while this request was running.");
    this.name = "StaleOrganizationError";
    this.stale = true;
  }
}

export async function api(path, options = {}) {
  const formData =
    typeof FormData !== "undefined" && options.body instanceof FormData;
  const organization = activeOrganization;
  const response = await fetch("/api" + path, {
    credentials: telegramInit ? "omit" : "include",
    ...options,
    headers: {
      ...(telegramInit?{"X-Telegram-Init":telegramInit}:{}),
      ...(organization ? { "X-Organization-Id": organization } : {}),
      ...(formData ? {} : { "Content-Type": "application/json" }),
      ...options.headers,
    },
    body:
      options.body === undefined
        ? undefined
        : formData
          ? options.body
          : JSON.stringify(options.body),
  });
  const answeredFor = response.headers.get("X-Organization-Id");
  if (
    organization !== activeOrganization ||
    (organization && answeredFor && answeredFor !== organization)
  )
    throw new StaleOrganizationError();
  if(options.asBlob && response.ok)return response.blob();
  if (response.status === 204) return null;
  const data = await response.json();
  if (!response.ok) {
    // `message` stays the primary text. Structured shipping errors also carry
    // a stable code, the related field, the next step and Arabic text.
    const error = new Error(data.error?.message || "Request failed.");
    error.status = response.status;
    error.code = data.error?.code;
    error.info = data.error || null;
    throw error;
  }
  return data;
}
export function params(values) {
  return new URLSearchParams(
    Object.entries(values).filter(
      ([, v]) => v !== "" && v !== undefined && v !== null,
    ),
  ).toString();
}
export function useApi(path, { keepPreviousData = true } = {}) {
  const [state, setState] = useState({ data: null, loading: true, error: "" });
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  useEffect(() => {
    if (!path) {
      setState({ data: null, loading: false, error: "" });
      return;
    }
    const controller = new AbortController();
    setState((s) => ({
      ...s,
      path,
      version,
      loading: true,
      error: "",
      data: keepPreviousData ? s.data : null,
    }));
    api(path, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted)
          setState({ path, version, data, loading: false, error: "" });
      })
      .catch((error) => {
        if (!controller.signal.aborted && !error.stale)
          setState({
            path,
            version,
            data: null,
            loading: false,
            error: error.message,
          });
      });
    return () => controller.abort();
  }, [path, version, keepPreviousData]);
  if (
    !keepPreviousData &&
    (!path || state.path !== path || state.version !== version)
  )
    return { data: null, loading: Boolean(path), error: "", reload };
  const { data, loading, error } = state;
  return { data, loading, error, reload };
}
export function useDebounced(value, delay = 250) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}
export const ConfigContext = createContext(null);
export const useConfig = () => useContext(ConfigContext);
// Amounts in the current organization's currency ("DA" for Algerian dinars).
let activeCurrency = "DZD";
export const setActiveCurrency = (currency) => {
  activeCurrency = currency || "DZD";
};
export const money = (n) =>
  new Intl.NumberFormat("en-DZ", { maximumFractionDigits: 2 }).format(n || 0) +
  (activeCurrency === "DZD" ? " DA" : ` ${activeCurrency}`);
export const number = (n) =>
  new Intl.NumberFormat("en-GB", { maximumFractionDigits: 2 }).format(n || 0);
export const human = (s) =>
  String(s || "")
    .toLowerCase()
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
export const date = (d, withTime = false) =>
  d
    ? new Intl.DateTimeFormat("en-GB", {
        day: "2-digit",
        month: "short",
        year: "numeric",
        ...(withTime ? { hour: "2-digit", minute: "2-digit" } : {}),
        timeZone: "Africa/Algiers",
      }).format(new Date(d))
    : "—";
export const dateInput = (d) =>
  new Date(+new Date(d || Date.now()) + 3600000).toISOString().slice(0, 10);
