// TVA Submissions — save the TVA quarter as submitted (accounts 442…, 6…, 7…
// line by line) and later see exactly what changed since: by account
// (parent → child) and, inside an account, by document (sales invoice /
// return, purchase invoice, manual JV) with who changed it and when.
// Payments are not part of the declaration and are left out.
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { axiosClient } from "../api/axiosClient";
import { getPayload, hasPerm } from "../auth/authz";
import ChangeDetail from "../activity-monitor/ChangeDetail";
import "../activity-monitor/ActivityMonitor.css";
import "./TvaSubmissions.css";

const fmt = (n) =>
  Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const signed = (n) => (Math.abs(n) < 0.005 ? "0.00" : `${n > 0 ? "+" : "−"}${fmt(Math.abs(n))}`);
const dmy = (s) => (s ? String(s).slice(0, 10).split("-").reverse().join("/") : "");
const dateTime = (s) => {
  if (!s) return "";
  const d = new Date(s);
  return `${dmy(d.toISOString().slice(0, 10))} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
const errText = (e) => e?.response?.data?.message || e?.message || "Something went wrong";

// TVA covers S and RVR invoices only (same filters as the trial balance).
const INVOICE_TYPES = [
  ["S", "S + RVR"],
  ["S_ONLY", "S only"],
  ["RVR", "RVR only"],
];
// labels for submissions saved with an older choice
const TYPE_LABEL = { ...Object.fromEntries(INVOICE_TYPES), ALL: "All", G: "G" };
const CURRENCIES = [
  ["USD", "USD"],
  ["LL", "LL"],
  ["BASE", "Base"],
];
const STATUS = {
  added: { icon: "🟢", label: "Added after submission", short: "Added", cls: "added" },
  deleted: { icon: "🔴", label: "Deleted", short: "Deleted", cls: "deleted" },
  changed: { icon: "🟡", label: "Amount changed", short: "Changed", cls: "changed" },
  movedIn: { icon: "🟣", label: "Date moved into the period", short: "Moved in", cls: "moved" },
  movedOut: { icon: "🟣", label: "Moved out of the period", short: "Moved out", cls: "moved" },
  same: { icon: "✓", label: "Same as submitted", short: "Same", cls: "same" },
};
const DOC_TYPE = { invoice: "Sales", purchase: "Purchase", jv: "JV" };

// Last full quarter → { from, to, name }
function lastQuarter() {
  const now = new Date();
  let q = Math.floor(now.getMonth() / 3); // current quarter index 0..3
  let y = now.getFullYear();
  if (q === 0) { q = 4; y -= 1; }
  const startMonth = (q - 1) * 3;
  const from = new Date(Date.UTC(y, startMonth, 1)).toISOString().slice(0, 10);
  const to = new Date(Date.UTC(y, startMonth + 3, 0)).toISOString().slice(0, 10);
  return { from, to, name: `TVA Q${q} ${y}` };
}
function quarterName(from, to) {
  const m = /^(\d{4})-(\d{2})-01$/.exec(from || "");
  if (!m) return "";
  const month = Number(m[2]);
  if ((month - 1) % 3) return "";
  const q = (month - 1) / 3 + 1;
  const end = new Date(Date.UTC(Number(m[1]), month - 1 + 3, 0)).toISOString().slice(0, 10);
  return end === to ? `TVA Q${q} ${m[1]}` : "";
}

// Account tree from account numbers: parent = longest other number that is a
// prefix. Totals roll up from children.
function buildTree(accounts, totals) {
  const nameOf = new Map(accounts.map((a) => [a.number, a.name]));
  const used = new Set(totals.map((t) => t.number));
  const nodesSet = new Set();
  for (const n of used) {
    nodesSet.add(n);
    for (const a of accounts) if (n !== a.number && n.startsWith(a.number)) nodesSet.add(a.number);
  }
  const numbers = Array.from(nodesSet).sort((a, b) => a.localeCompare(b, undefined, { numeric: false }));
  const byNum = new Map();
  const totalOf = new Map(totals.map((t) => [t.number, t]));
  for (const n of numbers) {
    const t = totalOf.get(n);
    byNum.set(n, {
      number: n,
      name: nameOf.get(n) || "",
      children: [],
      own: t || null,
      isNew: !!t?.isNew,
      sub: { dr: t?.submitted.dr || 0, cr: t?.submitted.cr || 0 },
      now: { dr: t?.now.dr || 0, cr: t?.now.cr || 0 },
    });
  }
  const roots = [];
  for (const n of numbers) {
    let parent = null;
    for (const p of numbers) if (p !== n && n.startsWith(p) && (!parent || p.length > parent.length)) parent = p;
    if (parent) byNum.get(parent).children.push(byNum.get(n));
    else roots.push(byNum.get(n));
  }
  const roll = (node) => {
    for (const c of node.children) {
      roll(c);
      node.sub.dr += c.sub.dr; node.sub.cr += c.sub.cr;
      node.now.dr += c.now.dr; node.now.cr += c.now.cr;
    }
    const credit = node.now.cr - node.now.dr > 0 || (node.now.cr === node.now.dr && node.sub.cr > node.sub.dr);
    node.credit = credit;
    const bal = (t) => (credit ? t.cr - t.dr : t.dr - t.cr);
    node.subBal = bal(node.sub);
    node.nowBal = bal(node.now);
    node.diff = Math.round((node.nowBal - node.subBal) * 100) / 100;
    node.changed =
      Math.abs(node.sub.dr - node.now.dr) > 0.004 || Math.abs(node.sub.cr - node.now.cr) > 0.004;
  };
  roots.forEach(roll);
  return { roots, byNum };
}

export default function TvaSubmissions() {
  const canManage = hasPerm("tvaSubmissions.manage");
  // archiving / restoring a submission is for admins only (nothing is ever deleted)
  const isAdmin = getPayload()?.role === "ADMIN";
  const [showArchived, setShowArchived] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [list, setList] = useState([]);
  const [listLoading, setListLoading] = useState(true);
  const [selectedId, setSelectedId] = useState(null);
  const [showNew, setShowNew] = useState(false);
  const [showLocks, setShowLocks] = useState(false);
  const [error, setError] = useState("");

  const loadList = useCallback(async (selectId) => {
    setListLoading(true);
    try {
      const { data } = await axiosClient.get("/tva-submissions", { params: { archived: showArchived ? 1 : 0 } });
      setList(data || []);
      setSelectedId((cur) => {
        const want = selectId !== undefined ? selectId : cur;
        return want && (data || []).some((x) => x.id === want) ? want : data?.[0]?.id ?? null;
      });
    } catch (e) {
      setError(errText(e));
    } finally {
      setListLoading(false);
    }
  }, [showArchived]);

  useEffect(() => {
    loadList();
  }, [loadList]);

  const onSaved = (sub) => {
    setShowNew(false);
    loadList(sub.id);
  };

  // after archive / restore: refresh the list and the open comparison
  const onArchiveChanged = (sub) => {
    setReloadKey((k) => k + 1);
    loadList(sub?.archivedAt && !showArchived ? null : sub?.id);
  };

  return (
    <div className="tva-page">
      <div className="tva-top tva-noprint">
        <Link to="/dashboard" className="tva-back">← Dashboard</Link>
        <h1>📑 TVA Submissions</h1>
        <span className="tva-top-hint">
          Save each quarter as submitted, then see exactly which documents changed afterwards.
        </span>
      </div>

      {error && <div className="tva-error tva-noprint">{error}</div>}

      <div className="tva-layout">
        <aside className="tva-card tva-side tva-noprint">
          <h3>Saved submissions</h3>
          {canManage && (
            <button
              type="button"
              className="tva-btn tva-btn-primary tva-new-btn"
              onClick={() => {
                setShowLocks(false);
                setShowNew(true);
                setSelectedId(null);
              }}
            >
              + Save a quarter as submitted
            </button>
          )}
          <button
            type="button"
            className={`tva-btn tva-locks-btn ${showLocks ? "active" : ""}`}
            onClick={() => {
              setShowNew(false);
              setShowLocks(true);
            }}
          >
            🔒 Locked periods
          </button>
          <label className="tva-inline tva-archived-toggle">
            <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> Show
            archived
          </label>
          {listLoading && !list.length && <div className="tva-muted tva-pad">Loading…</div>}
          {!listLoading && !list.length && (
            <div className="tva-muted tva-pad">No submissions saved yet.</div>
          )}
          {list.map((s) => (
            <button
              type="button"
              key={s.id}
              className={`tva-sub ${s.id === selectedId && !showNew && !showLocks ? "active" : ""} ${s.archivedAt ? "archived" : ""}`}
              onClick={() => {
                setShowLocks(false);
                setShowNew(false);
                setSelectedId(s.id);
              }}
            >
              <b>{s.name}</b>
              <span>
                {dmy(s.dateFrom)} – {dmy(s.dateTo)}
              </span>
              <span>
                Saved {dateTime(s.createdAt)}
                {s.createdByName ? ` by ${s.createdByName}` : ""}
              </span>
              {s.archivedAt ? (
                <span className="tva-archived-tag">🗄 Archived {dmy(String(s.archivedAt).slice(0, 10))}</span>
              ) : s.changedAccounts > 0 ? (
                <span className="tva-warn">
                  ⚠ {s.changedAccounts} account{s.changedAccounts === 1 ? "" : "s"} changed since
                </span>
              ) : (
                <span className="tva-ok">✓ Same as submitted</span>
              )}
            </button>
          ))}
        </aside>

        <main className="tva-main">
          {showLocks ? (
            <LockedPeriods canManage={canManage} isAdmin={isAdmin} />
          ) : showNew ? (
            <NewSubmission onCancel={() => setShowNew(false)} onSaved={onSaved} />
          ) : selectedId ? (
            <Compare
              key={`${selectedId}-${reloadKey}`}
              id={selectedId}
              isAdmin={isAdmin}
              onArchiveChanged={onArchiveChanged}
              onOpenLocks={() => setShowLocks(true)}
            />
          ) : (
            <div className="tva-card tva-empty">
              {canManage
                ? "Save a quarter as submitted to start tracking it."
                : "No submission selected."}
            </div>
          )}
        </main>
      </div>
    </div>
  );
}

// ── New submission ─────────────────────────────────────────────────────
function NewSubmission({ onCancel, onSaved }) {
  const q = useMemo(lastQuarter, []);
  const [from, setFrom] = useState(q.from);
  const [to, setTo] = useState(q.to);
  const [name, setName] = useState(q.name);
  const [nameTouched, setNameTouched] = useState(false);
  const [invoiceType, setInvoiceType] = useState("S");
  const [notes, setNotes] = useState("");
  const [lockPeriod, setLockPeriod] = useState(true);
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    if (!nameTouched) {
      const n = quarterName(from, to);
      if (n) setName(n);
    }
  }, [from, to, nameTouched]);

  // totals preview (to check against the printed trial balance)
  useEffect(() => {
    let alive = true;
    setPreview(null);
    if (!from || !to || from > to) return undefined;
    const t = setTimeout(() => {
      axiosClient
        .get("/tva-submissions/preview", { params: { from, to, invoiceType, currency: "USD" } })
        .then((r) => alive && setPreview(r.data))
        .catch((e) => alive && setErr(errText(e)));
    }, 300);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [from, to, invoiceType]);

  const tree = useMemo(() => {
    if (!preview) return null;
    const totals = preview.totals.map((t) => ({
      number: t.number,
      submitted: { dr: t.dr, cr: t.cr },
      now: { dr: t.dr, cr: t.cr },
    }));
    return buildTree(preview.accounts, totals);
  }, [preview]);

  const save = async () => {
    setBusy(true);
    setErr("");
    try {
      const { data } = await axiosClient.post("/tva-submissions", { name, from, to, invoiceType, notes, lockPeriod });
      onSaved(data);
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="tva-card tva-new">
      <div className="tva-head">
        <div>
          <h2>Save a quarter as submitted</h2>
          <div className="tva-muted">
            Freezes accounts <b>442…, 6…, 7…</b> (every child account) for the period, line by line. Payments are left out.
          </div>
        </div>
      </div>

      <div className="tva-form">
        <label>
          <span>Name</span>
          <input
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setNameTouched(true);
            }}
            placeholder="TVA Q1 2026"
          />
        </label>
        <label>
          <span>From</span>
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label>
          <span>To</span>
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </label>
        <label>
          <span>Invoice type</span>
          <select value={invoiceType} onChange={(e) => setInvoiceType(e.target.value)}>
            {INVOICE_TYPES.map(([v, l]) => (
              <option key={v} value={v}>{l}</option>
            ))}
          </select>
        </label>
        <label className="tva-form-wide">
          <span>Notes (optional)</span>
          <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Submitted to the ministry on …" />
        </label>
      </div>
      <label className={`tva-lock-choice ${lockPeriod ? "on" : ""}`}>
        <input type="checkbox" checked={lockPeriod} onChange={(e) => setLockPeriod(e.target.checked)} />
        <span>
          <b>🔒 Lock this period after saving</b> (recommended)
          <small>
            Nobody can add, change or delete S / RVR invoices, purchases or vouchers dated {from ? dmy(from) : "…"} –{" "}
            {to ? dmy(to) : "…"} until an admin unlocks it, so the submitted figures cannot change. G documents stay open.
          </small>
        </span>
      </label>

      <div className="tva-preview">
        <div className="tva-preview-title">
          What will be saved <span className="tva-muted">(USD — check it matches the trial balance you printed)</span>
        </div>
        {!tree ? (
          <div className="tva-muted tva-pad">Calculating…</div>
        ) : (
          <>
            <table className="tva-table">
              <thead>
                <tr>
                  <th>Account</th>
                  <th className="num">Debit</th>
                  <th className="num">Credit</th>
                  <th className="num">Balance</th>
                </tr>
              </thead>
              <tbody>
                {tree.roots.map((r) => (
                  <tr key={r.number}>
                    <td><b>{r.number}</b> <span className="tva-muted">{r.name}</span></td>
                    <td className="num">{fmt(r.sub.dr)}</td>
                    <td className="num">{fmt(r.sub.cr)}</td>
                    <td className="num">{fmt(r.subBal)} {r.credit ? "Cr" : "Dr"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="tva-muted tva-pad">
              {preview.lineCount.toLocaleString()} lines will be saved.
              {preview.excluded.lines > 0 &&
                ` ${preview.excluded.lines} payment line(s) on these accounts are left out.`}
            </div>
          </>
        )}
      </div>

      {err && <div className="tva-error">{err}</div>}

      <div className="tva-actions">
        <button type="button" className="tva-btn" onClick={onCancel}>Cancel</button>
        <button type="button" className="tva-btn tva-btn-primary" disabled={busy || !tree || !name.trim()} onClick={save}>
          {busy ? "Saving…" : "Save as submitted"}
        </button>
      </div>
    </div>
  );
}

// ── Compare a submission with today ───────────────────────────────────
function Compare({ id, isAdmin, onArchiveChanged, onOpenLocks }) {
  const navigate = useNavigate();
  const [currency, setCurrency] = useState("USD");
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [expanded, setExpanded] = useState(() => new Set());
  const [onlyChanged, setOnlyChanged] = useState(false);
  const [selected, setSelected] = useState(null);
  const [statusFilter, setStatusFilter] = useState("all");
  const [openDocs, setOpenDocs] = useState(() => new Set());
  const [history, setHistory] = useState({}); // docKey → { loading, rows, error }
  const [printMode, setPrintMode] = useState(null);
  const [archiving, setArchiving] = useState(false);
  const [lockInfo, setLockInfo] = useState(null);
  useEffect(() => {
    let alive = true;
    axiosClient
      .get(`/tva-submissions/${id}/lock`)
      .then(({ data }) => alive && setLockInfo(data))
      .catch(() => alive && setLockInfo({ lock: null, events: [] }));
    return () => {
      alive = false;
    };
  }, [id]);
  const unlockWindows = useMemo(() => unlockWindowsOf(lockInfo?.events), [lockInfo]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setErr("");
    axiosClient
      .get(`/tva-submissions/${id}/compare`, { params: { currency } })
      .then((r) => alive && setData(r.data))
      .catch((e) => alive && setErr(errText(e)))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [id, currency]);

  const tree = useMemo(() => (data ? buildTree(data.accounts, data.totals) : null), [data]);

  // every account open; select the first changed account
  useEffect(() => {
    if (!tree) return;
    const open = new Set();
    let firstLeaf = null;
    const walk = (n) => {
      if (n.children.length) open.add(n.number);
      if (n.changed && !n.children.some((c) => c.changed) && !firstLeaf) firstLeaf = n.number;
      n.children.forEach(walk);
    };
    tree.roots.forEach(walk);
    setExpanded(open);
    setSelected((cur) => cur ?? firstLeaf);
  }, [tree]);

  const docsAll = data?.docs || [];
  const selNode = selected && tree?.byNum.get(selected);
  // every document of the selected account (and its children), changed or not
  const [accountDocs, setAccountDocs] = useState({ key: null, docs: [], loading: false, error: "" });
  const [docSearch, setDocSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  useEffect(() => {
    if (!selected) return undefined;
    const key = `${selected}|${currency}`;
    let alive = true;
    setAccountDocs({ key, docs: [], loading: true, error: "" });
    axiosClient
      .get(`/tva-submissions/${id}/account-docs`, { params: { account: selected, currency } })
      .then((r) => alive && setAccountDocs({ key, docs: r.data?.docs || [], loading: false, error: "" }))
      .catch((e) => alive && setAccountDocs({ key, docs: [], loading: false, error: errText(e) }));
    return () => {
      alive = false;
    };
  }, [id, selected, currency]);

  const docsInAccount = useMemo(() => {
    if (!selected || accountDocs.key !== `${selected}|${currency}`) return [];
    const rank = (d) => (d.status === "same" ? 1 : 0);
    return accountDocs.docs.slice().sort(
      (a, b) =>
        rank(a) - rank(b) ||
        String(a.nowDate || a.submittedDate || "").localeCompare(String(b.nowDate || b.submittedDate || "")) ||
        String(a.docNumber || "").localeCompare(String(b.docNumber || ""), undefined, { numeric: true })
    );
  }, [accountDocs, selected, currency]);
  const counts = useMemo(() => {
    const c = { all: docsInAccount.length };
    for (const d of docsInAccount) c[d.status] = (c[d.status] || 0) + 1;
    return c;
  }, [docsInAccount]);
  // back to page 1 when the list changes
  useEffect(() => {
    setPage(1);
  }, [selected, currency, statusFilter, docSearch, pageSize]);

  const docSearchQ = docSearch.trim().toLowerCase();
  const docs = docsInAccount.filter(
    (d) =>
      (statusFilter === "all" || d.status === statusFilter) &&
      (!docSearchQ ||
        String(d.docNumber || "").toLowerCase().includes(docSearchQ) ||
        String(d.partyName || "").toLowerCase().includes(docSearchQ))
  );
  const pageCount = Math.max(1, Math.ceil(docs.length / pageSize));
  const curPage = Math.min(page, pageCount);
  const pageDocs = printMode ? docs : docs.slice((curPage - 1) * pageSize, curPage * pageSize);

  // load "changed by" for the documents on screen (a few at a time)
  useEffect(() => {
    const todo = docsInAccount.filter((d) => d.status !== "same" && !history[d.docKey]).slice(0, 60);
    if (!todo.length) return undefined;
    let alive = true;
    setHistory((h) => {
      const next = { ...h };
      todo.forEach((d) => (next[d.docKey] = { loading: true, rows: [] }));
      return next;
    });
    (async () => {
      for (let i = 0; i < todo.length; i += 4) {
        await Promise.all(
          todo.slice(i, i + 4).map(async (d) => {
            try {
              const { data: rows } = await axiosClient.get(`/tva-submissions/${id}/history`, {
                params: { docType: d.docType, docKey: d.docKey, docId: d.docId || "", jvIds: (d.jvIds || []).join(",") },
              });
              if (alive) setHistory((h) => ({ ...h, [d.docKey]: { loading: false, rows: rows || [] } }));
            } catch (e) {
              if (alive) setHistory((h) => ({ ...h, [d.docKey]: { loading: false, rows: [], error: errText(e) } }));
            }
          })
        );
        if (!alive) return;
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docsInAccount, id]);

  useEffect(() => {
    if (!printMode) return undefined;
    const done = () => setPrintMode(null);
    window.addEventListener("afterprint", done);
    const t = setTimeout(() => window.print(), 50);
    return () => {
      clearTimeout(t);
      window.removeEventListener("afterprint", done);
    };
  }, [printMode]);

  if (loading && !data) return <div className="tva-card tva-empty">Comparing with today…</div>;
  if (err) return <div className="tva-error">{err}</div>;
  if (!data || !tree) return null;

  const s = data.submission;
  const changedAccounts = Array.from(tree.byNum.values()).filter(
    (n) => n.changed && !n.children.some((c) => c.changed)
  );
  const docKeysChanged = new Set(docsAll.map((d) => d.docKey));
  const nodeDiffTotal = selNode ? selNode.diff : 0;
  const docsUnder = (num) => new Set(docsAll.filter((d) => d.accountNumber.startsWith(num)).map((d) => d.docKey)).size;
  const selectAccount = (num, scroll) => {
    setSelected(num);
    setStatusFilter("all");
    setDocSearch("");
    if (scroll) setTimeout(() => document.getElementById("tva-docs")?.scrollIntoView({ behavior: "smooth", block: "start" }), 30);
  };
  const focus = selNode && selNode.changed ? selNode : changedAccounts[0] || null;
  const docsDiffTotal = Math.round(docsInAccount.reduce((sum, d) => sum + docDiff(d, selNode), 0) * 100) / 100;
  const balOn = (t) => (selNode?.credit ? t.cr - t.dr : t.dr - t.cr);
  const docsSubTotal = Math.round(docsInAccount.reduce((sum, d) => sum + balOn(d.submitted), 0) * 100) / 100;
  const docsNowTotal = Math.round(docsInAccount.reduce((sum, d) => sum + balOn(d.now), 0) * 100) / 100;

  const toggle = (n) =>
    setExpanded((cur) => {
      const next = new Set(cur);
      next.has(n) ? next.delete(n) : next.add(n);
      return next;
    });

  const restore = async () => {
    if (!window.confirm(`Restore "${s.name}" to the list of submissions?`)) return;
    try {
      const { data: sub } = await axiosClient.post(`/tva-submissions/${id}/restore`);
      onArchiveChanged(sub);
    } catch (e) {
      setErr(errText(e));
    }
  };

  const openDoc = (d) => {
    if (d.docType === "invoice" && d.docId) {
      navigate(`/pos-system?openInvoiceId=${d.docId}&openInvoiceType=${encodeURIComponent(d.invoiceType || "S")}`);
    } else if (d.docType === "purchase" && d.docId) {
      navigate("/purchases-invoice", { state: { openPurchaseInvoiceId: d.docId } });
    } else if (d.docType === "jv" && d.openJvId) {
      navigate(`/journal-voucher/${d.openJvId}`);
    }
  };
  const canOpen = (d) =>
    d.status !== "deleted" &&
    ((d.docType === "invoice" && d.docId) || (d.docType === "purchase" && d.docId) || (d.docType === "jv" && d.openJvId));

  const rows = [];
  const pushRows = (n, depth) => {
    if (printMode === "submitted" ? n.isNew && !n.children.length : onlyChanged && !n.changed) return;
    rows.push({ n, depth });
    const showKids = printMode ? true : expanded.has(n.number);
    if (showKids) n.children.forEach((c) => pushRows(c, depth + 1));
  };
  tree.roots.forEach((r) => pushRows(r, 0));

  return (
    <div className={`tva-compare ${printMode ? `printing-${printMode}` : ""}`}>
      {archiving && (
        <ArchiveDialog
          sub={s}
          onCancel={() => setArchiving(false)}
          onDone={(sub) => {
            setArchiving(false);
            onArchiveChanged(sub);
          }}
        />
      )}
      <div className="tva-card">
        <div className="tva-head">
          <div>
            <h2>{s.name}</h2>
            <div className="tva-muted">
              Period {dmy(s.dateFrom)} – {dmy(s.dateTo)} · Accounts {s.prefixes.split(",").join(" · ")} ·
              Invoice type {TYPE_LABEL[s.invoiceType] || s.invoiceType} · Saved{" "}
              {dateTime(s.createdAt)}
              {s.createdByName ? ` by ${s.createdByName}` : ""}
            </div>
            {s.notes && <div className="tva-notes">📝 {s.notes}</div>}
            <LockStatus info={lockInfo} onOpenLocks={onOpenLocks} />
            {s.archivedAt && (
              <div className="tva-archived-banner">
                🗄 <b>Archived</b> on {dateTime(s.archivedAt)}
                {s.archivedByName ? ` by ${s.archivedByName}` : ""} — Reason: {s.archiveReason}
                <div className="tva-muted small">
                  Kept with all its saved lines; it only no longer appears in the list.
                </div>
              </div>
            )}
            {!s.formatVersion && (
              <div className="tva-old">
                ⚠ This submission was saved before G invoices were counted with their OFR amounts (as the trial
                balance does), so its G lines were saved as 0. Save the quarter again{isAdmin ? " and archive this one" : ""}.
              </div>
            )}
          </div>
          <div className="tva-head-actions tva-noprint">
            <label className="tva-inline">
              Currency{" "}
              <select value={currency} onChange={(e) => setCurrency(e.target.value)}>
                {CURRENCIES.map(([v, l]) => (
                  <option key={v} value={v}>{l}</option>
                ))}
              </select>
            </label>
            <button type="button" className="tva-btn" onClick={() => setPrintMode("submitted")}>🖨 Print submitted version</button>
            <button type="button" className="tva-btn" onClick={() => setPrintMode("compare")}>🖨 Print comparison</button>
            {isAdmin && !s.archivedAt && (
              <button type="button" className="tva-btn tva-btn-danger" onClick={() => setArchiving(true)}>
                🗄 Archive
              </button>
            )}
            {isAdmin && s.archivedAt && (
              <button type="button" className="tva-btn" onClick={restore}>↩ Restore</button>
            )}
          </div>
        </div>

        {printMode !== "submitted" && (
          <div className="tva-stats">
            <div className="tva-stat">
              <div className="l">Accounts in the submission</div>
              <div className="v">{data.totals.length}</div>
            </div>
            <div className={`tva-stat ${changedAccounts.length ? "hl" : "good"}`}>
              <div className="l">Accounts that changed</div>
              <div className="v">{changedAccounts.length}</div>
            </div>
            <div className={`tva-stat ${docKeysChanged.size ? "hl" : "good"}`}>
              <div className="l">Documents changed after submitting</div>
              <div className="v">{docKeysChanged.size}</div>
            </div>
            <div className={`tva-stat ${focus ? "hl" : "good"}`}>
              <div className="l">{focus ? `Total difference (${focus.number}${focus.name ? " " + focus.name : ""})` : "Total difference"}</div>
              <div className="v">{focus ? `${signed(focus.diff)} ${focus.credit ? "Cr" : "Dr"}` : "0.00"}</div>
            </div>
          </div>
        )}
        {printMode !== "submitted" &&
          (changedAccounts.length ? (
            <div className="tva-note">
              ℹ The differences below come from documents dated inside {dmy(s.dateFrom)} – {dmy(s.dateTo)} that were{" "}
              <b>added, deleted or edited after {dateTime(s.createdAt)}</b>. They add up exactly to each account's
              difference.
            </div>
          ) : (
            <div className="tva-note tva-note-ok">
              ✓ Nothing changed since this was submitted on {dateTime(s.createdAt)} — every account below is the same as
              submitted.
            </div>
          ))}
        {data.excluded.lines > 0 && printMode !== "submitted" && (
          <div className="tva-note">
            ℹ {data.excluded.lines} payment line(s) on these accounts in this period are not part of the submission
            (Dr {fmt(data.excluded.dr)} · Cr {fmt(data.excluded.cr)}).
          </div>
        )}
      </div>

      <section className="tva-card">
        <div className="tva-section-head">
          <h3>
            {printMode === "submitted" ? "Accounts as submitted" : "Accounts"}{" "}
            {printMode !== "submitted" && (
              <span className="tva-muted small">click an account to see its documents</span>
            )}
          </h3>
          <label className="tva-inline tva-noprint">
            <input type="checkbox" checked={onlyChanged} onChange={(e) => setOnlyChanged(e.target.checked)} /> Only
            accounts with differences
          </label>
        </div>
        {rows.length === 0 ? (
          <div className="tva-ok tva-pad">✓ Every account is the same as when it was submitted.</div>
        ) : (
          <table className="tva-table tva-accounts">
            <thead>
              {printMode === "submitted" ? (
                <tr>
                  <th>Account</th>
                  <th className="num">Debit</th>
                  <th className="num">Credit</th>
                  <th className="num">Balance</th>
                </tr>
              ) : (
                <tr>
                  <th>Account</th>
                  <th className="num">Submitted</th>
                  <th className="num">Now</th>
                  <th className="num">Difference</th>
                  <th />
                </tr>
              )}
            </thead>
            <tbody>
              {rows.map(({ n, depth }) =>
                printMode === "submitted" ? (
                  <tr key={n.number}>
                    <td style={{ paddingLeft: 12 + depth * 18 }}>
                      <b>{n.number}</b> <span className="tva-muted">{n.name}</span>
                    </td>
                    <td className="num">{fmt(n.sub.dr)}</td>
                    <td className="num">{fmt(n.sub.cr)}</td>
                    <td className="num">{fmt(n.subBal)} {n.credit ? "Cr" : "Dr"}</td>
                  </tr>
                ) : (
                  <tr
                    key={n.number}
                    className={`${n.changed ? "acc-chg" : "acc-ok"} ${selected === n.number ? "acc-sel" : ""}`}
                    onClick={() => selectAccount(n.number, n.changed)}
                  >
                    <td style={{ paddingLeft: 12 + depth * 18 }}>
                      {n.children.length > 0 ? (
                        <button
                          type="button"
                          className="tva-caret"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggle(n.number);
                          }}
                          aria-label={expanded.has(n.number) ? "Collapse" : "Expand"}
                        >
                          {expanded.has(n.number) ? "▾" : "▸"}
                        </button>
                      ) : (
                        <span className="tva-caret-space" />
                      )}
                      <b>{n.number}</b> <span className="tva-muted">{n.name}</span>
                      {n.isNew && <span className="tva-pill moved">new account</span>}
                    </td>
                    <td className="num" title={`Debit ${fmt(n.sub.dr)} · Credit ${fmt(n.sub.cr)}`}>
                      {fmt(n.subBal)} <span className="tva-side-tag">{n.credit ? "Cr" : "Dr"}</span>
                    </td>
                    <td className="num" title={`Debit ${fmt(n.now.dr)} · Credit ${fmt(n.now.cr)}`}>
                      {fmt(n.nowBal)} <span className="tva-side-tag">{n.credit ? "Cr" : "Dr"}</span>
                    </td>
                    <td className={`num diff ${n.changed ? (n.diff > 0 ? "pos" : n.diff < 0 ? "neg" : "zero") : "zero"}`}>
                      {n.changed ? signed(n.diff) : "—"}
                    </td>
                    <td>
                      {n.changed ? (
                        <span className="tva-pill changed">
                          {docsUnder(n.number)} document{docsUnder(n.number) === 1 ? "" : "s"} changed →
                        </span>
                      ) : (
                        <span className="tva-ok small">✓ Same as submitted</span>
                      )}
                    </td>
                  </tr>
                )
              )}
            </tbody>
          </table>
        )}
      </section>

      {printMode !== "submitted" && !selNode && (
        <section className="tva-card" id="tva-docs">
          <div className="tva-pad tva-muted">Click an account above to see its documents.</div>
        </section>
      )}

      {printMode !== "submitted" && selNode && (
        <section className="tva-card" id="tva-docs">
          <div className="tva-section-head">
            <h3>
              {selNode.number} {selNode.name} — documents{" "}
              <span className="tva-muted small">
                {counts.all || 0} in the period
                {counts.all ? ` · ${(counts.all || 0) - (counts.same || 0)} changed` : ""}
              </span>
            </h3>
            <input
              className="tva-search tva-noprint"
              value={docSearch}
              onChange={(e) => setDocSearch(e.target.value)}
              placeholder="Search number or customer / supplier…"
            />
            <div className="tva-chips tva-noprint">
              <Chip on={statusFilter === "all"} onClick={() => setStatusFilter("all")}>All {counts.all || 0}</Chip>
              {Object.entries(STATUS).map(([k, v]) => (
                <Chip key={k} on={statusFilter === k} disabled={!counts[k]} onClick={() => setStatusFilter(k)}>
                  {v.icon} {v.short} {counts[k] || 0}
                </Chip>
              ))}
            </div>
          </div>
          {accountDocs.loading ? (
            <div className="tva-muted tva-pad">Loading the documents…</div>
          ) : accountDocs.error ? (
            <div className="tva-error">{accountDocs.error}</div>
          ) : docsInAccount.length === 0 ? (
            <div className="tva-muted tva-pad">No documents on this account in this period.</div>
          ) : (
            <table className="tva-table tva-docs">
              <thead>
                <tr>
                  <th>Document</th>
                  {selNode.children.length > 0 && <th>Account</th>}
                  <th>Date</th>
                  <th>Customer / supplier</th>
                  <th className="num">Submitted</th>
                  <th className="num">Now</th>
                  <th className="num">Difference</th>
                  <th>What happened</th>
                  <th>Changed by</th>
                  <th className="tva-noprint" />
                </tr>
              </thead>
              <tbody>
                {pageDocs.map((d) => {
                  const k = `${d.accountNumber}|${d.docKey}`;
                  const isSame = d.status === "same";
                  const open = !isSame && (openDocs.has(k) || printMode === "compare");
                  const h = history[d.docKey];
                  const users = h ? Array.from(new Set(h.rows.map((r) => r.username).filter(Boolean))) : [];
                  const last = h?.rows?.[h.rows.length - 1];
                  const acc = tree.byNum.get(d.accountNumber) || selNode;
                  const diff = docDiff(d, acc);
                  const st = STATUS[d.status] || STATUS.changed;
                  return (
                    <React.Fragment key={k}>
                      <tr
                        className={`doc-row ${isSame ? "doc-same" : "doc-chg"}`}
                        onClick={() =>
                          !isSame &&
                          setOpenDocs((cur) => {
                            const next = new Set(cur);
                            next.has(k) ? next.delete(k) : next.add(k);
                            return next;
                          })
                        }
                      >
                        <td>
                          <span className="tva-caret-text tva-noprint">{isSame ? "" : open ? "▾" : "▸"}</span>
                          <b>{d.docNumber || d.docKey}</b>{" "}
                          <span className={`tva-type t-${d.docType}`}>
                            {DOC_TYPE[d.docType]}
                            {d.invoiceType ? ` ${d.invoiceType}` : ""}
                          </span>
                        </td>
                        {selNode.children.length > 0 && <td>{d.accountNumber}</td>}
                        <td className="nowrap">
                          {d.submittedDate && d.nowDate && d.submittedDate !== d.nowDate ? (
                            <>
                              <s>{dmy(d.submittedDate)}</s> → {dmy(d.nowDate)}
                            </>
                          ) : (
                            dmy(d.nowDate || d.submittedDate)
                          )}
                        </td>
                        <td className="party">
                          {d.partyName || "—"}
                          {missingIn(d, currency) && (
                            <div className="tva-missing" title="The voucher has no amount in this currency (e.g. its exchange rate was 0). Switch the currency to Base to see it, or fix the rate on the voucher.">
                              ⚠ {fmt(missingIn(d, currency))} in Base · no {currency} amount on the voucher
                            </div>
                          )}
                        </td>
                        <td className="num">{fmtBal(d.submitted, acc)}</td>
                        <td className="num">{d.status === "deleted" || d.status === "movedOut" ? "—" : fmtBal(d.now, acc)}</td>
                        <td className={`num diff ${diff > 0 ? "pos" : diff < 0 ? "neg" : "zero"}`}>{isSame ? "—" : signed(diff)}</td>
                        <td>
                          <span className={`tva-pill ${st.cls}`}>
                            {st.icon} {st.label}
                          </span>
                          {d.note && <div className="tva-muted small">{d.note}</div>}
                        </td>
                        <td>
                          {isSame ? (
                            <span className="tva-muted small">—</span>
                          ) : !h || h.loading ? (
                            <span className="tva-muted small">…</span>
                          ) : users.length ? (
                            <>
                              {users.map((u) => (
                                <span key={u} className="tva-user">{u}</span>
                              ))}
                              <div className="tva-muted small">last {dateTime(last?.createdAt)}</div>
                            </>
                          ) : (
                            <span className="tva-muted small">Not in the activity log</span>
                          )}
                        </td>
                        <td className="tva-noprint">
                          <button
                            type="button"
                            className="tva-btn tva-btn-sm"
                            disabled={!canOpen(d)}
                            title={canOpen(d) ? "Open the document" : "The document no longer exists"}
                            onClick={(e) => {
                              e.stopPropagation();
                              openDoc(d);
                            }}
                          >
                            Open
                          </button>
                        </td>
                      </tr>
                      {open && (
                        <tr className="doc-hist">
                          <td colSpan={selNode.children.length > 0 ? 10 : 9}>
                            <History h={h} unlockWindows={unlockWindows} />
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={selNode.children.length > 0 ? 4 : 3}>
                    Total of {docsInAccount.length} document{docsInAccount.length === 1 ? "" : "s"}
                  </td>
                  <td className="num">{fmt(docsSubTotal)}</td>
                  <td className="num">{fmt(docsNowTotal)}</td>
                  <td className={`num diff ${docsDiffTotal > 0 ? "pos" : docsDiffTotal < 0 ? "neg" : "zero"}`}>
                    {signed(docsDiffTotal)}
                  </td>
                  <td colSpan={3}>
                    {Math.abs(docsSubTotal - selNode.subBal) < 0.01 && Math.abs(docsNowTotal - selNode.nowBal) < 0.01 ? (
                      <span className="tva-ok">
                        ✓ Matches the account{selNode.changed ? " — explains 100% of its difference" : ""}
                      </span>
                    ) : (
                      <span className="tva-warn">
                        Account: submitted {fmt(selNode.subBal)}, now {fmt(selNode.nowBal)}
                      </span>
                    )}
                  </td>
                </tr>
              </tfoot>
            </table>
          )}
          {!accountDocs.loading && docs.length > 0 && (
            <Pager
              page={curPage}
              pageCount={pageCount}
              pageSize={pageSize}
              total={docs.length}
              onPage={setPage}
              onPageSize={setPageSize}
            />
          )}
        </section>
      )}
    </div>
  );
}

// A document's difference on an account, on that account's balance side.
function docDiff(d, acc) {
  const credit = acc ? acc.credit : d.now.cr + d.submitted.cr > d.now.dr + d.submitted.dr;
  const bal = (t) => (credit ? t.cr - t.dr : t.dr - t.cr);
  return Math.round((bal(d.now) - bal(d.submitted)) * 100) / 100;
}
function fmtBal(t, acc) {
  if (!t.dr && !t.cr) return "0.00";
  const credit = acc ? acc.credit : t.cr > t.dr;
  return fmt(credit ? t.cr - t.dr : t.dr - t.cr);
}

// [{from, to|null, username, reason}] — the times the period stood unlocked
function unlockWindowsOf(events) {
  const out = [];
  let open = null;
  for (const e of events || []) {
    if (e.action === "UNLOCKED") open = { from: new Date(e.createdAt), to: null, username: e.username, reason: e.reason };
    else if (e.action === "LOCKED" && open) {
      open.to = new Date(e.createdAt);
      out.push(open);
      open = null;
    }
  }
  if (open) out.push(open);
  return out;
}
function windowAt(windows, at) {
  if (!windows?.length || !at) return null;
  const t = new Date(at);
  return windows.find((w) => t >= w.from && (!w.to || t <= w.to)) || null;
}

function LockStatus({ info, onOpenLocks }) {
  if (!info) return null;
  const { lock, events } = info;
  const unlocks = (events || []).filter((e) => e.action === "UNLOCKED");
  return (
    <div className={`tva-lockline ${lock?.isLocked ? "locked" : "open"}`}>
      {!lock ? (
        <>🔓 This period is <b>not locked</b> — documents in it can still be changed.</>
      ) : lock.isLocked ? (
        <>
          🔒 Period <b>locked</b> since {dateTime(lock.changedAt || lock.createdAt)}
          {lock.changedByName ? ` by ${lock.changedByName}` : ""}
          {unlocks.length > 0 && (
            <span className="tva-muted">
              {" "}
              · unlocked {unlocks.length} time{unlocks.length === 1 ? "" : "s"} since saving (see below)
            </span>
          )}
        </>
      ) : (
        <>
          🔓 Period <b>unlocked</b> on {dateTime(lock.changedAt)}
          {lock.changedByName ? ` by ${lock.changedByName}` : ""} — Reason: {lock.changeReason || "—"}
        </>
      )}{" "}
      <button type="button" className="tva-link tva-noprint" onClick={onOpenLocks}>
        Locked periods →
      </button>
      {unlocks.length > 0 && (
        <ul className="tva-lock-events">
          {unlocks.map((e) => (
            <li key={e.id}>
              🔓 {dateTime(e.createdAt)} · {e.username || "—"} — {e.reason || "—"}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const QUARTERS = [
  ["Q1", "01-01", "03-31"],
  ["Q2", "04-01", "06-30"],
  ["Q3", "07-01", "09-30"],
  ["Q4", "10-01", "12-31"],
];

function LockedPeriods({ canManage, isAdmin }) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [openHist, setOpenHist] = useState(() => new Set());
  const [unlocking, setUnlocking] = useState(null);
  const [adding, setAdding] = useState(false);
  const year0 = new Date().getFullYear();
  const [year, setYear] = useState(year0);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [name, setName] = useState("");

  const load = useCallback(async () => {
    try {
      const { data } = await axiosClient.get("/period-locks");
      setData(data);
    } catch (e) {
      setErr(errText(e));
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const pickQuarter = (q) => {
    setFrom(`${year}-${q[1]}`);
    setTo(`${year}-${q[2]}`);
    setName(`TVA ${q[0]} ${year}`);
  };

  const act = async (fn) => {
    setBusy(true);
    setErr("");
    try {
      await fn();
      await load();
      return true;
    } catch (e) {
      setErr(errText(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const add = () =>
    act(() => axiosClient.post("/period-locks", { name, dateFrom: from, dateTo: to })).then((ok) => {
      if (ok) {
        setAdding(false);
        setFrom("");
        setTo("");
        setName("");
      }
    });
  const relock = (l) => {
    if (!window.confirm(`Lock "${l.name}" again?`)) return;
    act(() => axiosClient.post(`/period-locks/${l.id}/lock`, {}));
  };

  const locks = data?.locks || [];
  const prot = data?.protection;
  const lockedCount = locks.filter((l) => l.isLocked).length;

  return (
    <div className="tva-card tva-locks">
      <div className="tva-head">
        <div>
          <h2>🔒 Locked periods</h2>
          <div className="tva-muted">
            While a period is locked nobody can add, change, delete or re-date S / RVR invoices, purchase invoices,
            returns or vouchers dated inside it, so a submitted TVA cannot change. G documents stay open; existing
            payments and receipts stay editable (they are not part of TVA). Saving a TVA submission locks its period.
          </div>
        </div>
        {canManage && !adding && (
          <div className="tva-head-actions">
            <button type="button" className="tva-btn tva-btn-primary" onClick={() => setAdding(true)}>
              + Lock a period
            </button>
          </div>
        )}
      </div>

      {prot && !prot.active && (
        <div className="tva-error">
          ⚠ The database safety net is <b>off</b> ({prot.error || "not installed yet"}). Changes are still blocked
          by the app, but not changes made outside it.{" "}
          {isAdmin && (
            <button
              type="button"
              className="tva-link"
              disabled={busy}
              onClick={() => act(() => axiosClient.post("/period-locks/protection/reinstall"))}
            >
              Try again
            </button>
          )}
        </div>
      )}
      {err && <div className="tva-error">{err}</div>}

      {adding && (
        <div className="tva-lock-form">
          <div className="tva-lock-quick">
            <span>Quarter</span>
            <select value={year} onChange={(e) => setYear(Number(e.target.value))}>
              {Array.from({ length: 8 }, (_, i) => year0 - 6 + i).map((y) => (
                <option key={y} value={y}>{y}</option>
              ))}
            </select>
            {QUARTERS.map((q) => (
              <button key={q[0]} type="button" className="tva-btn" onClick={() => pickQuarter(q)}>
                {q[0]}
              </button>
            ))}
          </div>
          <div className="tva-form">
            <label>
              <span>Name</span>
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. TVA Q1 2026" />
            </label>
            <label>
              <span>From</span>
              <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
            </label>
            <label>
              <span>To</span>
              <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
            </label>
          </div>
          <div className="tva-actions">
            <button type="button" className="tva-btn" disabled={busy} onClick={() => setAdding(false)}>Cancel</button>
            <button type="button" className="tva-btn tva-btn-primary" disabled={busy || !from || !to} onClick={add}>
              🔒 Lock {from && to ? `${dmy(from)} – ${dmy(to)}` : "period"}
            </button>
          </div>
        </div>
      )}

      {!data ? (
        <div className="tva-muted tva-pad">Loading…</div>
      ) : !locks.length ? (
        <div className="tva-muted tva-pad">No period is locked yet.</div>
      ) : (
        <>
          <div className="tva-muted small tva-pad">
            {lockedCount} locked · {locks.length - lockedCount} unlocked
          </div>
          <table className="tva-table tva-locks-table">
            <thead>
              <tr>
                <th>Period</th>
                <th>Dates</th>
                <th>Status</th>
                <th>Last change</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {locks.map((l) => {
                const histOpen = openHist.has(l.id);
                return (
                  <React.Fragment key={l.id}>
                    <tr className={l.isLocked ? "" : "lock-open"}>
                      <td>
                        <b>{l.name}</b>
                        {l.submissionId ? <div className="tva-muted small">from a TVA submission</div> : null}
                      </td>
                      <td className="nowrap">
                        {dmy(l.dateFrom)} – {dmy(l.dateTo)}
                      </td>
                      <td>
                        {l.isLocked ? (
                          <span className="tva-pill lock">🔒 Locked</span>
                        ) : (
                          <span className="tva-pill unlock">🔓 Unlocked</span>
                        )}
                      </td>
                      <td className="small">
                        {dateTime(l.changedAt || l.createdAt)}
                        {l.changedByName ? ` · ${l.changedByName}` : ""}
                        {l.changeReason ? <div className="tva-muted">{l.changeReason}</div> : null}
                      </td>
                      <td className="nowrap">
                        {l.isLocked && isAdmin && (
                          <button type="button" className="tva-btn tva-btn-danger" disabled={busy} onClick={() => setUnlocking(l)}>
                            🔓 Unlock
                          </button>
                        )}
                        {!l.isLocked && canManage && (
                          <button type="button" className="tva-btn tva-btn-primary" disabled={busy} onClick={() => relock(l)}>
                            🔒 Lock again
                          </button>
                        )}{" "}
                        <button
                          type="button"
                          className="tva-link"
                          onClick={() =>
                            setOpenHist((cur) => {
                              const next = new Set(cur);
                              next.has(l.id) ? next.delete(l.id) : next.add(l.id);
                              return next;
                            })
                          }
                        >
                          History ({l.events.length}) {histOpen ? "▴" : "▾"}
                        </button>
                      </td>
                    </tr>
                    {histOpen && (
                      <tr className="tva-lock-hist">
                        <td colSpan={5}>
                          <ul>
                            {l.events.map((e) => (
                              <li key={e.id}>
                                {e.action === "UNLOCKED" ? "🔓 Unlocked" : "🔒 Locked"} · {dateTime(e.createdAt)} ·{" "}
                                {e.username || "—"}
                                {e.reason ? ` — ${e.reason}` : ""}
                              </li>
                            ))}
                          </ul>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </>
      )}

      {unlocking && (
        <UnlockDialog
          lock={unlocking}
          onCancel={() => setUnlocking(null)}
          onDone={async () => {
            setUnlocking(null);
            await load();
          }}
        />
      )}
    </div>
  );
}

function UnlockDialog({ lock, onCancel, onDone }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const submit = async () => {
    setBusy(true);
    setErr("");
    try {
      await axiosClient.post(`/period-locks/${lock.id}/unlock`, { reason: reason.trim() });
      onDone();
    } catch (e) {
      setErr(errText(e));
      setBusy(false);
    }
  };
  return (
    <div className="tva-modal-back" onMouseDown={(e) => e.target === e.currentTarget && !busy && onCancel()}>
      <div className="tva-modal" role="dialog" aria-modal="true" aria-labelledby="tva-unlock-title">
        <h3 id="tva-unlock-title">Unlock “{lock.name}”?</h3>
        <p className="tva-muted">
          While it is unlocked, invoices, purchases and vouchers dated {dmy(lock.dateFrom)} – {dmy(lock.dateTo)} can be
          changed again, and the submitted TVA may stop matching. Every change made meanwhile is marked on the TVA page
          as made during this unlock. <b>Lock it again as soon as the correction is done.</b>
        </p>
        <label className="tva-modal-label">
          Reason (required)
          <textarea
            autoFocus
            rows={3}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Correct the VAT account on S26-0412 (posted to 443101 by mistake)"
          />
        </label>
        {err && <div className="tva-error">{err}</div>}
        <div className="tva-actions">
          <button type="button" className="tva-btn" disabled={busy} onClick={onCancel}>Cancel</button>
          <button type="button" className="tva-btn tva-btn-danger" disabled={reason.trim().length < 5 || busy} onClick={submit}>
            {busy ? "Unlocking…" : "🔓 Unlock"}
          </button>
        </div>
      </div>
    </div>
  );
}

function ArchiveDialog({ sub, onCancel, onDone }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const ok = reason.trim().length >= 5;
  const submit = async () => {
    setBusy(true);
    setErr("");
    try {
      const { data } = await axiosClient.post(`/tva-submissions/${sub.id}/archive`, { reason: reason.trim() });
      onDone(data);
    } catch (e) {
      setErr(errText(e));
      setBusy(false);
    }
  };
  return (
    <div className="tva-modal-back" onMouseDown={(e) => e.target === e.currentTarget && !busy && onCancel()}>
      <div className="tva-modal" role="dialog" aria-modal="true" aria-labelledby="tva-arch-title">
        <h3 id="tva-arch-title">Archive “{sub.name}”?</h3>
        <p className="tva-muted">
          Nothing is deleted: the submission and all its saved lines are kept as evidence. It is only hidden from the
          list (tick “Show archived” to see it) and an admin can restore it. Who archived it, when and why are recorded.
        </p>
        <label className="tva-modal-label">
          Reason (required)
          <textarea
            autoFocus
            rows={3}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Saved with the wrong period — replaced by TVA Q1 2026 (re-saved on …)"
          />
        </label>
        {err && <div className="tva-error">{err}</div>}
        <div className="tva-actions">
          <button type="button" className="tva-btn" disabled={busy} onClick={onCancel}>Cancel</button>
          <button type="button" className="tva-btn tva-btn-danger" disabled={!ok || busy} onClick={submit}>
            {busy ? "Archiving…" : "Archive"}
          </button>
        </div>
      </div>
    </div>
  );
}

function Pager({ page, pageCount, pageSize, total, onPage, onPageSize }) {
  const from = (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  // first, last, and two around the current page
  const nums = Array.from(new Set([1, page - 2, page - 1, page, page + 1, page + 2, pageCount]))
    .filter((n) => n >= 1 && n <= pageCount)
    .sort((a, b) => a - b);
  return (
    <div className="tva-pager tva-noprint">
      <span className="tva-muted">
        Showing {from.toLocaleString()}–{to.toLocaleString()} of {total.toLocaleString()}
      </span>
      <div className="tva-pager-btns">
        <button type="button" className="tva-btn tva-btn-sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>
          ‹ Prev
        </button>
        {nums.map((n, i) => (
          <React.Fragment key={n}>
            {i > 0 && n - nums[i - 1] > 1 && <span className="tva-muted">…</span>}
            <button
              type="button"
              className={`tva-btn tva-btn-sm ${n === page ? "tva-btn-primary" : ""}`}
              onClick={() => onPage(n)}
            >
              {n}
            </button>
          </React.Fragment>
        ))}
        <button type="button" className="tva-btn tva-btn-sm" disabled={page >= pageCount} onClick={() => onPage(page + 1)}>
          Next ›
        </button>
      </div>
      <label className="tva-inline">
        Per page
        <select value={pageSize} onChange={(e) => onPageSize(Number(e.target.value))}>
          {[50, 100, 200].map((n) => (
            <option key={n} value={n}>{n}</option>
          ))}
        </select>
      </label>
    </div>
  );
}

// The document has an amount in Base (account currency) but none in the
// chosen currency — e.g. a JV saved with an exchange rate of 0.
function missingIn(d, currency) {
  if (currency === "BASE" || !d.base) return 0;
  const has = (t) => Math.abs(t.dr) > 0.004 || Math.abs(t.cr) > 0.004;
  const shown = has(d.submitted) || has(d.now);
  if (shown) return 0;
  const b = has(d.base.now) ? d.base.now : d.base.submitted;
  return has(b) ? Math.abs(b.dr - b.cr) || Math.max(b.dr, b.cr) : 0;
}

function Chip({ on, disabled, onClick, children }) {
  return (
    <button type="button" className={`tva-chip ${on ? "on" : ""}`} disabled={disabled} onClick={onClick}>
      {children}
    </button>
  );
}

function History({ h, unlockWindows }) {
  if (!h || h.loading) return <div className="tva-hist tva-muted">Loading the change history…</div>;
  if (h.error) return <div className="tva-hist tva-error">{h.error}</div>;
  if (!h.rows.length)
    return (
      <div className="tva-hist tva-muted">
        No change to this document was recorded in the activity log after the submission.
      </div>
    );
  return (
    <div className="tva-hist">
      <div className="tva-hist-title">Changes since the submission</div>
      <ul>
        {h.rows.map((r) => (
          <li key={r.id}>
            <div className="tva-hist-head">
              <span className="t">{dateTime(r.createdAt)}</span>
              <span className="u">{r.username || "—"}</span>
              <span className="d">{r.description}</span>
              {(() => {
                const w = windowAt(unlockWindows, r.createdAt);
                return w ? (
                  <span className="tva-unlock-tag" title={w.reason || ""}>
                    🔓 made while an admin had unlocked the period ({w.username || "admin"}
                    {w.reason ? ` — ${w.reason}` : ""})
                  </span>
                ) : null;
              })()}
            </div>
            {r.metadata?.changes && <ChangeDetail changes={r.metadata.changes} />}
          </li>
        ))}
      </ul>
    </div>
  );
}
