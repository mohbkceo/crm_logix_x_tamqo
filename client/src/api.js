import {
  useEffect,
  useState,
  useCallback,
  createContext,
  useContext,
} from "react";
export async function api(path, options = {}) {
  const formData =
    typeof FormData !== "undefined" && options.body instanceof FormData;
  const response = await fetch("/api" + path, {
    credentials: "include",
    ...options,
    headers: formData
      ? { ...options.headers }
      : { "Content-Type": "application/json", ...options.headers },
    body:
      options.body === undefined
        ? undefined
        : formData
          ? options.body
          : JSON.stringify(options.body),
  });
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
        if (!controller.signal.aborted)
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
export const money = (n) =>
  new Intl.NumberFormat("en-DZ", { maximumFractionDigits: 2 }).format(n || 0) +
  " DA";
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
