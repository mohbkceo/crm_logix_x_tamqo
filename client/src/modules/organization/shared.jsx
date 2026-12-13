import { useCallback, useState } from "react";
import { api } from "../../api";

// Submit helper: one busy flag, one error message, no duplicate submissions.
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = useCallback(async (fn) => {
    setBusy(true);
    setError("");
    try {
      return await fn();
    } catch (e) {
      if (!e.stale) setError(e.message);
      return undefined;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, setError, run };
}

export const send = (path, method, body) => api(path, { method, body });

export const groupPermissions = (permissions) =>
  Object.entries(
    permissions.reduce((groups, permission) => {
      const resource = permission.slice(0, permission.lastIndexOf("."));
      (groups[resource] ||= []).push(permission);
      return groups;
    }, {}),
  );
