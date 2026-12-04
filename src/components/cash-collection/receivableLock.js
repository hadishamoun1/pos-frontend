// Cash Collections → "Create Receivable" lock: only one browser tab at a time
// (backend: cash-collections/receivable-lock.service.ts). The tab that takes
// it sends a heartbeat while the Receivables form is open and releases it on
// save / cancel / failure; if heartbeats stop, the server frees it after 45s.
import { axiosClient } from "../api/axiosClient";

export const LOCK_HEARTBEAT_MS = 15000;

const timeOf = (iso) => {
  const d = iso ? new Date(iso) : null;
  return d && !isNaN(d.getTime())
    ? d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })
    : "";
};

// Banner / button text for a lock status from the server.
export const lockedByText = (lock) =>
  lock?.locked ? `${lock.lockedBy || "Another user"} is creating receivables${lock.since ? ` (since ${timeOf(lock.since)})` : ""}` : "";

// User-facing message for a failed acquire / heartbeat.
export const lockErrorMessage = (err) => {
  const data = err?.response?.data || {};
  if (data.sameUser) return data.message;
  if (data.lock?.locked) return `${lockedByText(data.lock)}. Please wait until they finish.`;
  return data.message || err?.message || "Create Receivable is not available right now.";
};

export async function acquireReceivableLock() {
  const { data } = await axiosClient.post("/cash-collections/receivable-lock/acquire");
  return data.token;
}

export const heartbeatReceivableLock = (token) =>
  axiosClient.post("/cash-collections/receivable-lock/heartbeat", { token });

export const releaseReceivableLock = (token) =>
  token
    ? axiosClient.post("/cash-collections/receivable-lock/release", { token }).catch(() => {})
    : Promise.resolve();

// For page unload (tab closed / refreshed): a normal request may be cut off,
// so use fetch with keepalive.
export function releaseReceivableLockOnUnload(token) {
  if (!token) return;
  try {
    const auth = sessionStorage.getItem("token");
    fetch(`${axiosClient.defaults.baseURL}/cash-collections/receivable-lock/release`, {
      method: "POST",
      keepalive: true,
      headers: {
        "Content-Type": "application/json",
        ...(auth ? { Authorization: `Bearer ${auth}` } : {}),
      },
      body: JSON.stringify({ token }),
    }).catch(() => {});
  } catch {}
}

// Releasing when the Receivables page unmounts is delayed a moment and
// cancelled if the page mounts again straight away (React StrictMode mounts
// twice in development) — otherwise the form would lose its own lock.
const pendingRelease = new Map();
export function scheduleReceivableLockRelease(token) {
  if (!token) return;
  clearTimeout(pendingRelease.get(token));
  pendingRelease.set(
    token,
    setTimeout(() => {
      pendingRelease.delete(token);
      releaseReceivableLock(token);
    }, 500)
  );
}
export function cancelReceivableLockRelease(token) {
  clearTimeout(pendingRelease.get(token));
  pendingRelease.delete(token);
}
