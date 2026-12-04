// src/components/cash-collection/CashCollectionsPage.jsx
import React, { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { axiosClient } from "../api/axiosClient";
import { createSocket } from "../api/socketClient";
import ViewCashflowModal from "./CashCollectionsPreviewModal";
import EditCollectionModal from "./EditCollectionModal";
import NotificationModal from "../recievables/NotificationModal"; 
import "./cash-collections.css";

function todayYmd() {
  const d = new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function fmt(n) {
  const x = Number(n);
  if (!Number.isFinite(x)) return "";
  return x.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

function safeName(obj, fallback) {
  if (!obj) return fallback;
  return obj.name || obj.customerName || obj.fullName || obj.username || fallback;
}

function currencyCodeFromRow(r) {
  const c = r?.currency;
  const code = c?.currencyCode || c?.code || c?.name || "";
  return String(code || "").toUpperCase();
}

/**
 * ✅ Build the exact paper HTML.
 */
function buildPaperHtml({ groupedRows, filters, printDate, autoPrint }) {
  const esc = (s) =>
    String(s ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");

  const filterLineParts = [];
  if (filters?.from) filterLineParts.push(`من: ${esc(filters.from)}`);
  if (filters?.to) filterLineParts.push(`إلى: ${esc(filters.to)}`);
  if (filters?.employeeId) filterLineParts.push(`الموظف: ${esc(filters.employeeId)}`);
  if (filters?.method) filterLineParts.push(`الطريقة: ${esc(filters.method)}`);
  if (filters?.q) filterLineParts.push(`بحث: ${esc(filters.q)}`);
  const filterLine = filterLineParts.join("  |  ");

  const totalUsd = groupedRows.reduce((s, g) => s + Number(g.usd || 0), 0);
  const totalLl = groupedRows.reduce((s, g) => s + Number(g.ll || 0), 0);

  // ✅ UPDATED: notes first (bold), then method
  const detailsHtml = (g) => {
    const parts = [];
    parts.push(`<span class="d-customer">${esc(g.customerName || "")}</span>`);
    
    // ✅ Notes first (bold)
    if (g.notes) parts.push(`<strong class="d-notes">${esc(g.notes)}</strong>`);
    
    // ✅ Method second
    if (g.method) parts.push(`<span class="d-method">${esc(g.method)}</span>`);
    
    return parts.join(` <span class="sep">—</span> `);
  };

  const bodyRows = groupedRows
    .map((g, idx) => {
      return `
        <tr class="${g.isCreated ? "row-created" : ""}">
          <td class="c-doc">${idx + 1}</td>
          <td class="c-details">${detailsHtml(g)}</td>
          <td class="c-driver">${esc(g.driverName || "")}</td>
          <td class="c-rec">${esc(g.employeeName || "")}</td>
          <td class="c-usd">${g.usd ? esc(fmt(g.usd)) : ""}</td>
          <td class="c-ll">${g.ll ? esc(fmt(g.ll)) : ""}</td>
        </tr>
      `;
    })
    .join("");

  const MIN_ROWS = 18;
  const padCount = Math.max(0, MIN_ROWS - groupedRows.length);
  const padRows = Array.from({ length: padCount })
    .map(
      (_, i) => `
      <tr>
        <td class="c-doc">${groupedRows.length + i + 1}</td>
        <td class="c-details"></td>
        <td class="c-driver"></td>
        <td class="c-rec"></td>
        <td class="c-usd"></td>
        <td class="c-ll"></td>
      </tr>
    `
    )
    .join("");

  const totalsRow = `
    <tr class="total-row">
      <td class="c-doc"></td>
      <td class="c-details total-label" colspan="3">المجموع</td>
      <td class="c-usd total-num">${totalUsd ? esc(fmt(totalUsd)) : ""}</td>
      <td class="c-ll total-num">${totalLl ? esc(fmt(totalLl)) : ""}</td>
    </tr>
  `;

  return `
<!doctype html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="utf-8" />
  <title>حركة الصندوق اليومية</title>
  <style>
    @page { size: A4 portrait; margin: 10mm; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: "Tahoma", "Arial", "Noto Naskh Arabic", "Amiri", sans-serif;
      color: #000;
      direction: rtl;
    }
    .sheet { width: 100%; }
    .top {
      display: grid;
      grid-template-columns: 1fr auto 1fr;
      align-items: end;
      gap: 8px;
      margin-bottom: 8px;
    }
    .top .left, .top .right { font-size: 13px; white-space: nowrap; }
    .top .title { text-align: center; font-weight: 700; font-size: 18px; }
    .meta {
      display: flex;
      justify-content: space-between;
      gap: 10px;
      font-size: 12px;
      margin: 6px 0 10px;
    }
    .meta .filters {
      flex: 1;
      text-align: right;
      opacity: 0.9;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      table-layout: fixed;
      font-size: 13px;
    }
    th, td {
      border: 1px solid #000;
      padding: 6px 6px;
      vertical-align: top;
    }
    th { text-align: center; font-weight: 700; }

    .c-doc     { width: 5%; text-align: center; white-space: nowrap; }
    .c-details { width: 48%; white-space: normal; line-height: 1.35; word-break: break-word; }
    .c-driver  { width: 10%; text-align: center; white-space: nowrap; }
    .c-rec     { width: 9%; text-align: center; white-space: nowrap; }
    .c-usd     { width: 14%; text-align: center; white-space: nowrap; }
    .c-ll      { width: 14%; text-align: center; white-space: nowrap; }

    tbody tr td { height: 28px; }
    tr { page-break-inside: avoid; }
    thead { display: table-header-group; }

    .sep { opacity: 0.9; }
    .d-notes { font-weight: 900; font-size: 13px; }

    .total-row td { font-weight: 900; background: #f5f5f5; }
    .total-label { text-align: center; font-size: 13px; }
    .total-num { text-align: center; font-size: 13px; }

    .footerNote { margin-top: 8px; font-size: 11px; opacity: 0.85; }
  </style>
</head>
<body>
  <div class="sheet">
    <div class="top">
      <div class="right">رقم: ...............</div>
      <div class="title">حركة الصندوق اليومية</div>
      <div class="left">التاريخ: ${esc(printDate)}</div>
    </div>

    <div class="meta">
      <div class="filters">${filterLine ? esc(filterLine) : ""}</div>
    </div>

    <table>
      <thead>
        <tr>
          <th class="c-doc">رقم</th>
          <th class="c-details">البيانات</th>
          <th class="c-driver">الشوفير</th>
          <th class="c-rec">المستلم</th>
          <th class="c-usd">القبضة $$</th>
          <th class="c-ll">القبضة LL</th>
        </tr>
      </thead>
      <tbody>
        ${bodyRows}
        ${padRows}
        ${totalsRow}
      </tbody>
    </table>

    <div class="footerNote">
      تم الطباعة من نظام الـ POS — عدد السجلات: ${groupedRows.length}
    </div>
  </div>

  ${
    autoPrint
      ? `
  <script>
    window.onload = function () {
      setTimeout(function () {
        window.focus();
        window.print();
      }, 120);
    };
  </script>
  `
      : ""
  }
</body>
</html>
  `;
}

/**
 * ✅ Group rows into "paper rows"
 */
function groupRowsForPaper(allRows) {
  const map = new Map();

  for (const r of allRows) {
    const driverName = String(r?.driverName || "").trim();

    const key = [
      r?.date || "",
      r?.customerId || "",
      r?.employeeId || "",
      driverName,
      (r?.reference || "").trim(),
      (r?.notes || "").trim(),
      (r?.method || "").trim(),
    ].join("|");

    const customerName = safeName(r?.customer, r?.customerId ?? "");
    const employeeName = safeName(r?.employee, r?.employeeId ?? "");

    const amt = Number(r?.amount || 0);
    const code = currencyCodeFromRow(r);

    if (!map.has(key)) {
      map.set(key, {
        key,
        customerName,
        notes: r?.notes ? String(r.notes) : "",
        method: r?.method ? String(r.method) : "",
        driverName: driverName || "",
        employeeName,
        usd: 0,
        ll: 0,
        isCreated: !!r?.receivableEntryId,
      });
    }

    const g = map.get(key);
    g.isCreated = g.isCreated || !!r?.receivableEntryId;

    if (code === "USD" || code === "$" || String(code).includes("USD")) {
      g.usd += Number.isFinite(amt) ? amt : 0;
    } else if (
      code === "LL" ||
      code === "LBP" ||
      String(code).includes("LBP") ||
      String(code).includes("LL")
    ) {
      g.ll += Number.isFinite(amt) ? amt : 0;
    } else {
      g.usd += Number.isFinite(amt) ? amt : 0;
    }
  }

  return Array.from(map.values());
}

// ✅ helper: convert method to receivable pmtType
function mapMethodToPmtType(method) {
  const m = String(method || "").toUpperCase();
  if (m === "WHISH") return "Cash";
  if (m === "CHEQUE") return "Cheque";
  if (m === "OTHER") return "Other";
  return "Cash";
}

// Filters are remembered so that coming back after creating a receivable
// lands on the same list instead of resetting to today.
const FILTERS_KEY = "cashCollections_filters";

export default function CashCollectionsPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const [date, setDate] = useState(todayYmd());

  const [customerId, setCustomerId] = useState(null);
  const [customerInput, setCustomerInput] = useState("");
  const [customerPickLabel, setCustomerPickLabel] = useState("");
  const [customerSuggestions, setCustomerSuggestions] = useState([]);
  const [showSuggestions, setShowSuggestions] = useState(false);

  const [amountUSD, setAmountUSD] = useState("");
  const [amountLL, setAmountLL] = useState("");

  const [method, setMethod] = useState("CASH");
  const [currencies, setCurrencies] = useState([]);

  const [reference, setReference] = useState("");
  const [notes, setNotes] = useState("");
  const [driverName, setDriverName] = useState("");

  const [saving, setSaving] = useState(false);
  const [employees, setEmployees] = useState([]);
  const [editingRow, setEditingRow] = useState(null);

  const [filters, setFilters] = useState(() => {
    const defaults = {
      from: todayYmd(),
      to: todayYmd(),
      q: "",
      method: "",
      employeeId: "",
      page: 1,
      limit: 200,
      sortBy: "createdAt",
      sortDir: "ASC",
    };
    if (!location.state?.fromReceivables) return defaults;
    try {
      return { ...defaults, ...(JSON.parse(sessionStorage.getItem(FILTERS_KEY) || "null") || {}) };
    } catch {
      return defaults;
    }
  });

  useEffect(() => {
    try {
      sessionStorage.setItem(FILTERS_KEY, JSON.stringify(filters));
    } catch {}
  }, [filters]);

  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);

  // Result of the "create receivable" trip: saved, failed, or cancelled.
  const [notif, setNotif] = useState(() => {
    const back = location.state;
    if (!back?.fromReceivables) return { open: false, type: "info", message: "" };
    const count = Number(back.createdCount) || 0;
    if (back.error) {
      return {
        open: true,
        type: "error",
        message:
          `Receivable not saved: ${back.error}` +
          (count > 0
            ? ` (${count} receivable${count === 1 ? " was" : "s were"} created before the error — check before retrying.)`
            : ""),
      };
    }
    if (count > 0) {
      return {
        open: true,
        type: "success",
        message: count > 1 ? `${count} receivables created` : "Receivable created",
      };
    }
    return { open: false, type: "info", message: "" }; // cancelled
  });

  // Clear the "came back from receivables" flag so a refresh doesn't repeat it.
  useEffect(() => {
    if (location.state?.fromReceivables) navigate(location.pathname, { replace: true, state: {} });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [duplicateConflict, setDuplicateConflict] = useState(null);
  const [requestingApproval, setRequestingApproval] = useState(false);
  const [approvalRequests, setApprovalRequests] = useState(null);
  const [approvalsLoading, setApprovalsLoading] = useState(false);

  const suggestBoxRef = useRef(null);
  const printFrameRef = useRef(null);

  const [previewOpen, setPreviewOpen] = useState(false);
  // Who (if anyone) is in Create Receivable right now — updated live.
  const [receivableLock, setReceivableLock] = useState(null);
  const [previewHtml, setPreviewHtml] = useState("");
  const [previewDraft, setPreviewDraft] = useState(null);
  const previewFiltersRef = useRef(null);

  const pageSum = useMemo(
    () => rows.reduce((s, r) => s + Number(r.amount || 0), 0),
    [rows]
  );

  function findCurrencyIdByCode(code) {
    const want = String(code || "").toUpperCase();
    const found = currencies.find(
      (c) => String(c.currencyCode || "").toUpperCase() === want
    );
    return found ? Number(found.id) : null;
  }

  function findCurrencyIdLL() {
    return findCurrencyIdByCode("LL") ?? findCurrencyIdByCode("LBP") ?? null;
  }

  async function loadCurrencies() {
    try {
      const { data } = await axiosClient.get(`/currency/v1/dropdown/currencycodes`);
      setCurrencies(Array.isArray(data) ? data : []);
    } catch (e) {
      setCurrencies([]);
      const status = e?.response?.status;
      setNotif({
        open: true,
        type: "error",
        message:
          status === 403
            ? "No permission: currency.view (cannot load currencies)"
            : "Failed to load currencies",
      });
    }
  }

  async function loadEmployees() {
    const tries = [
      { url: "/users/v1/dropdown", params: {} },
      { url: "/user/v1/dropdown", params: {} },
      { url: "/users", params: {} },
    ];

    for (const t of tries) {
      try {
        const { data } = await axiosClient.get(t.url, { params: t.params });
        const list = Array.isArray(data) ? data : data?.rows || data?.data || [];
        if (Array.isArray(list) && list.length) {
          setEmployees(list);
          return;
        }
      } catch {}
    }
    setEmployees([]);
  }

  async function searchCustomers(query) {
    const q = String(query || "").trim();
    if (q.length < 2) {
      setCustomerSuggestions([]);
      return;
    }
    const { data } = await axiosClient.get(`/customers/v1/search`, {
      params: { query: q },
    });
    const list = Array.isArray(data) ? data : data?.rows || [];
    setCustomerSuggestions(list);
  }

  function buildListParams(f) {
    const params = { ...f };
    if (params.method === "") delete params.method;
    if (params.employeeId === "") delete params.employeeId;
    if (!params.q?.trim()) delete params.q;
    if (!params.from) delete params.from;
    if (!params.to) delete params.to;
    return params;
  }

  // silent: refresh in place (live updates) without the "Loading..." swap.
  async function loadList(nextFilters = filters, { silent = false } = {}) {
    if (!silent) setLoading(true);
    try {
      const { data } = await axiosClient.get(`/cash-collections`, {
        params: buildListParams(nextFilters),
      });
      setRows(data?.rows || []);
      setTotal(data?.total || 0);
    } catch (e) {
      if (silent) return;
      setNotif({
        open: true,
        type: "error",
        message: e?.response?.data?.message || "Failed to load cash collections",
      });
    } finally {
      if (!silent) setLoading(false);
    }
  }

  function buildDraftFromCreateForm() {
    if (!customerId) return null;

    const usd = Number(amountUSD);
    const ll = Number(amountLL);

    const hasUsd = Number.isFinite(usd) && usd > 0;
    const hasLl = Number.isFinite(ll) && ll > 0;
    if (!hasUsd && !hasLl) return null;

    const common = {
      customerId: String(customerId),
      customerName: customerPickLabel || "",
      date,
      type: "S",
      pmtType: mapMethodToPmtType(method),
      invoiceId: "",
      comments: notes || "",
      exchangeRate: "89,500",
    };

    const out = [];
    if (hasUsd) {
      out.push({ ...common, currency: "USD", cashNumber: String(usd), amountExchanged: "" });
    }
    if (hasLl) {
      out.push({ ...common, currency: "LL", cashNumber: String(ll), amountExchanged: "" });
    }
    return { rows: out };
  }

function buildDraftFromFilteredRows(allRows) {
    const list = Array.isArray(allRows) ? allRows : [];
    if (!list.length) return null;

    const pending = list.filter((r) => !r?.receivableEntryId);
    if (!pending.length) {
      return { rows: [], __info: "ALL_ALREADY_CONVERTED" };
    }

    const out = [];

    for (const r of pending) {
      const cid = String(r.customerId ?? "");
      if (!cid) continue;

      const customerName = safeName(r?.customer, cid);
      const code = currencyCodeFromRow(r);
      const amt = Number(r?.amount || 0);
      const method = String(r?.method || "CASH");

      const currency =
        code === "LL" || code === "LBP" || code.includes("LBP") || code.includes("LL")
          ? "LL"
          : "USD";

      out.push({
        customerId: cid,
        customerName,
        date: todayYmd(),
        type: "S",
        pmtType: mapMethodToPmtType(filters.method || method),
        invoiceId: "",
        comments: r?.notes || "",
        exchangeRate: "89,500",
        currency,
        cashNumber: String(Number.isFinite(amt) ? amt : 0),
        amountExchanged: "",
        sourceCashCollectionIds: [r.id],
      });
    }

    return { rows: out };
  }

  function resetForm() {
    setCustomerId(null);
    setCustomerInput("");
    setCustomerPickLabel("");
    setCustomerSuggestions([]);
    setShowSuggestions(false);
    setAmountUSD("");
    setAmountLL("");
    setMethod("CASH");
    setReference("");
    setNotes("");
    setDriverName("");
  }

  async function createCollection() {
    if (!customerId) {
      setNotif({ open: true, type: "error", message: "Please select a customer" });
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      setNotif({ open: true, type: "error", message: "Date must be YYYY-MM-DD" });
      return;
    }

    const usd = Number(amountUSD);
    const ll = Number(amountLL);
    const hasUsd = Number.isFinite(usd) && usd > 0;
    const hasLl = Number.isFinite(ll) && ll > 0;

    if (!hasUsd && !hasLl) {
      setNotif({ open: true, type: "error", message: "Enter USD and/or LL amount" });
      return;
    }

    const usdId = hasUsd ? findCurrencyIdByCode("USD") : null;
    const llId = hasLl ? findCurrencyIdLL() : null;

    if (hasUsd && !usdId) {
      setNotif({ open: true, type: "error", message: "USD currency not found in currencies table" });
      return;
    }
    if (hasLl && !llId) {
      setNotif({ open: true, type: "error", message: "LL (or LBP) currency not found in currencies table" });
      return;
    }

    const refFinal = reference.trim() ? reference.trim() : `CC-${Date.now()}`;
    const basePayload = {
      date,
      customerId,
      method,
      reference: refFinal,
      notes: notes.trim() ? notes.trim() : null,
      driverName: driverName.trim() ? driverName.trim() : null,
    };

    const allPayloads = [];
    if (hasUsd) allPayloads.push({ ...basePayload, amount: usd, currencyId: usdId });
    if (hasLl) allPayloads.push({ ...basePayload, amount: ll, currencyId: llId });

    setSaving(true);
    setDuplicateConflict(null);
    try {
      const conflicts = [];
      let savedCount = 0;

      for (const payload of allPayloads) {
        try {
          await axiosClient.post(`/cash-collections`, payload);
          savedCount++;
        } catch (err) {
          if (err?.response?.status === 409) {
            conflicts.push({
              payload,
              conflictingEntry: err?.response?.data?.conflictingEntry ?? null,
            });
          } else {
            throw err;
          }
        }
      }

      if (conflicts.length > 0) {
        setDuplicateConflict({ conflicts, customerName: customerPickLabel });
        if (savedCount > 0) {
          const next = { ...filters, page: 1 };
          setFilters(next);
          await loadList(next);
        }
        return;
      }

      setNotif({ open: true, type: "success", message: "Saved" });
      resetForm();
      const next = { ...filters, page: 1 };
      setFilters(next);
      await loadList(next);
    } catch (e) {
      setNotif({ open: true, type: "error", message: e?.response?.data?.message || "Failed to save" });
    } finally {
      setSaving(false);
    }
  }

  async function deleteRow(id) {
    if (!window.confirm("Delete this collection?")) return;
    try {
      await axiosClient.delete(`/cash-collections/${id}`);
      await loadList(filters);
      setNotif({ open: true, type: "success", message: "Deleted" });
    } catch (e) {
      setNotif({ open: true, type: "error", message: e?.response?.data?.message || "Failed to delete" });
    }
  }

  async function requestAdminApproval() {
    if (!duplicateConflict) return;
    setRequestingApproval(true);
    try {
      for (const { payload, conflictingEntry } of duplicateConflict.conflicts) {
        await axiosClient.post(`/cash-collections/approval-requests`, {
          ...payload,
          conflictingEntryId: conflictingEntry?.id ?? null,
        });
      }
      setNotif({ open: true, type: "success", message: "Approval request sent to admin" });
      setDuplicateConflict(null);
      resetForm();
    } catch (e) {
      const msg = e?.response?.data?.message;
      if (msg === "approval_request_already_pending") {
        setNotif({ open: true, type: "warning", message: "An approval request for this entry is already pending" });
        setDuplicateConflict(null);
      } else {
        setNotif({ open: true, type: "error", message: msg || "Failed to send approval request" });
      }
    } finally {
      setRequestingApproval(false);
    }
  }

  async function loadApprovalRequests() {
    setApprovalsLoading(true);
    try {
      const { data } = await axiosClient.get(`/cash-collections/approval-requests`, {
        params: { status: "PENDING" },
      });
      setApprovalRequests(Array.isArray(data) ? data : []);
    } catch (e) {
      if (e?.response?.status === 403) {
        setApprovalRequests(null); // not admin
      }
    } finally {
      setApprovalsLoading(false);
    }
  }

  async function handleApproveRequest(id) {
    try {
      await axiosClient.post(`/cash-collections/approval-requests/${id}/approve`);
      setNotif({ open: true, type: "success", message: "Approved — entry created" });
      await loadApprovalRequests();
      const next = { ...filters, page: 1 };
      setFilters(next);
      await loadList(next);
    } catch (e) {
      setNotif({ open: true, type: "error", message: e?.response?.data?.message || "Failed to approve" });
    }
  }

  async function handleRejectRequest(id) {
    try {
      await axiosClient.post(`/cash-collections/approval-requests/${id}/reject`);
      setNotif({ open: true, type: "success", message: "Request rejected" });
      await loadApprovalRequests();
    } catch (e) {
      setNotif({ open: true, type: "error", message: e?.response?.data?.message || "Failed to reject" });
    }
  }

  async function fetchAllForPaper(appliedFilters) {
    const base = { ...appliedFilters, page: 1, limit: 200 };
    const all = [];
    let page = 1;

    while (true) {
      const params = buildListParams({ ...base, page });
      const { data } = await axiosClient.get(`/cash-collections`, { params });
      const batch = data?.rows || [];
      all.push(...batch);

      const totalCount = Number(data?.total || 0);
      if (all.length >= totalCount) break;
      if (batch.length === 0) break;

      page += 1;
      if (page > 2000) break;
    }

    return all;
  }

  async function buildPaperHtmlForCurrentFilters({ autoPrint }) {
    const applied = { ...filters };
    const allRows = await fetchAllForPaper(applied);
    const groupedRows = groupRowsForPaper(allRows);

    return buildPaperHtml({
      groupedRows,
      filters: applied,
      printDate: todayYmd(),
      autoPrint,
    });
  }

  async function printFiltered() {
    try {
      const html = await buildPaperHtmlForCurrentFilters({ autoPrint: true });
      const iframe = printFrameRef.current;
      if (!iframe) throw new Error("Print iframe missing");
      iframe.srcdoc = html;
    } catch (e) {
      setNotif({ open: true, type: "error", message: e?.response?.data?.message || e?.message || "Failed to print" });
    }
  }

  async function viewFiltered() {
    await buildPreview({ ...filters });
  }

  // Builds the preview for `applied` filters. Live updates call it again with
  // the filters the preview was opened with, while it is open.
  async function buildPreview(applied, { live = false } = {}) {
    try {
      const allRows = await fetchAllForPaper(applied);

      const groupedRows = groupRowsForPaper(allRows);
      const html = buildPaperHtml({
        groupedRows,
        filters: applied,
        printDate: todayYmd(),
        autoPrint: false,
      });

      setPreviewHtml(html);

      const draftFromForm = buildDraftFromCreateForm();
      const draftFromFilters = buildDraftFromFilteredRows(allRows);

      if (draftFromForm) {
        setPreviewDraft(draftFromForm);
      } else {
        if (draftFromFilters?.__info === "ALL_ALREADY_CONVERTED") {
          setPreviewDraft({ rows: [] });
         
        } else {
          setPreviewDraft(draftFromFilters);
        }
      }

      previewFiltersRef.current = applied;
      if (!live) setPreviewOpen(true);
    } catch (e) {
      if (live) return;
      setNotif({
        open: true,
        type: "error",
        message: e?.response?.data?.message || e?.message || "Failed to build preview",
      });
    }
  }

  async function printFromPreview() {
    await printFiltered();
  }

  useEffect(() => {
    function onDocClick(e) {
      if (!suggestBoxRef.current) return;
      if (!suggestBoxRef.current.contains(e.target)) setShowSuggestions(false);
    }
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, []);

  useEffect(() => {
    loadCurrencies();
    loadEmployees();
    loadList(filters);
    loadApprovalRequests();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    loadList(filters);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters.page, filters.limit, filters.sortBy, filters.sortDir]);

  // Live updates: any user creating, editing, deleting, converting to a
  // receivable or approving refreshes this list. The event carries no rows —
  // the list is refetched so each user still only sees what they may see.
  const liveRef = useRef({});
  liveRef.current = {
    filters,
    approvalsShown: approvalRequests !== null,
    previewOpen,
    // latest versions, so the handler never uses stale form/filter state
    loadList,
    loadApprovalRequests,
    buildPreview,
  };
  useEffect(() => {
    axiosClient
      .get("/cash-collections/receivable-lock")
      .then((res) => setReceivableLock(res.data || null))
      .catch(() => {});
  }, []);

  useEffect(() => {
    const socket = createSocket();
    let timer = null;
    socket.on("cashCollections:receivableLock", (lock) => setReceivableLock(lock || null));
    socket.on("cashCollections:changed", (evt) => {
      clearTimeout(timer);
      // A burst of changes (e.g. several rows posted at once) reloads once.
      timer = setTimeout(() => {
        const live = liveRef.current;
        live.loadList(live.filters, { silent: true });
        if (live.previewOpen && previewFiltersRef.current) {
          live.buildPreview(previewFiltersRef.current, { live: true });
        }
        if (live.approvalsShown && String(evt?.action || "").startsWith("approval")) {
          live.loadApprovalRequests();
        }
      }, 300);
    });
    return () => {
      clearTimeout(timer);
      socket.off("cashCollections:changed");
      socket.off("cashCollections:receivableLock");
      socket.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ✅ NotificationModal expects: success | error | warning
  const modalType =
    notif.type === "success" ? "success" : notif.type === "error" ? "error" : "warning";

  return (
    <div className="cc-page">
      {/* ✅ Notification Modal */}
      {notif.open && (
        <NotificationModal
          type={modalType}
          message={notif.message}
          onClose={() => setNotif((p) => ({ ...p, open: false }))}
          confirmLabel="OK"
        />
      )}

      <iframe
        ref={printFrameRef}
        title="print-frame"
        style={{ position: "absolute", left: "-9999px", top: "-9999px", width: 0, height: 0, border: 0 }}
      />

      <ViewCashflowModal
        open={previewOpen}
        title="حركة الصندوق اليومية — Preview"
        html={previewHtml}
        onClose={() => setPreviewOpen(false)}
        onPrint={printFromPreview}
        fontScale={1.35}
        prefillDraft={previewDraft}
        receivablesRoute="/recivables"
        receivableLock={receivableLock}
      />

      <div className="cc-header">
        <div>
          <div className="cc-title">Cash Collections</div>
          <div className="cc-subtitle">Track who collected money from which customer</div>
        </div>
      </div>

      {editingRow && (
        <EditCollectionModal
          row={editingRow}
          currencies={currencies}
          onClose={() => setEditingRow(null)}
          onSaved={async () => {
            setEditingRow(null);
            await loadList(filters);
            setNotif({ open: true, type: "success", message: "Collection updated" });
          }}
        />
      )}

      {/* ================== DUPLICATE WARNING MODAL ================== */}
      {duplicateConflict && (
        <div className="cc-dup-overlay">
          <div className="cc-dup-modal">
            <div className="cc-dup-modal-icon">⚠</div>
            <h2 className="cc-dup-modal-title">Duplicate Entry Detected</h2>
            <div className="cc-dup-modal-body">
              {duplicateConflict.customerName && (
                <p className="cc-dup-modal-customer" dir="auto">
                  <strong>{duplicateConflict.customerName}</strong>
                </p>
              )}
              <p className="cc-dup-modal-amounts">
                {duplicateConflict.conflicts.map((c, i) => (
                  <span key={i}>
                    {Number(c.payload.amount).toLocaleString("en-US", { maximumFractionDigits: 2 })}
                    {" · "}
                    {c.payload.date}
                    {i < duplicateConflict.conflicts.length - 1 ? " / " : ""}
                  </span>
                ))}
                {" "}already exists in the system.
              </p>
              {duplicateConflict.conflicts[0]?.conflictingEntry && (
                <p className="cc-dup-modal-ref">
                  Conflicting entry #{duplicateConflict.conflicts[0].conflictingEntry.id}
                  {" · "}{duplicateConflict.conflicts[0].conflictingEntry.date}
                  {" · "}{duplicateConflict.conflicts[0].conflictingEntry.method}
                </p>
              )}
            </div>
            <div className="notification-modal-buttons">
              <button
                className="notification-modal-button notification-modal-cancel-button"
                onClick={() => setDuplicateConflict(null)}
              >
                Cancel
              </button>
              <button
                className="notification-modal-button cc-dup-confirm-btn"
                disabled={requestingApproval}
                onClick={requestAdminApproval}
              >
                {requestingApproval ? "Sending..." : "Request Approval"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ================== CREATE CARD ================== */}
      <div className="cc-card">
        <div className="cc-card-head">
          <div className="cc-card-title">Add Collection</div>
          <button className="btn primary" disabled={saving} onClick={createCollection}>
            {saving ? "Saving..." : "Save"}
          </button>
        </div>

        <div className="cc-grid">
          <div className="cc-field">
            <label>Date</label>
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>

          <div className="cc-field cc-customer" ref={suggestBoxRef}>
            <label>Customer</label>
            <input
              dir="auto"
              lang="ar"
              value={customerPickLabel || customerInput}
              placeholder="Search customer..."
              onChange={(e) => {
                setCustomerPickLabel("");
                setCustomerId(null);
                setCustomerInput(e.target.value);
                setShowSuggestions(true);
                searchCustomers(e.target.value);
              }}
              onFocus={() => {
                setShowSuggestions(true);
                if (!customerPickLabel) searchCustomers(customerInput);
              }}
            />

            {showSuggestions && !customerPickLabel && customerSuggestions.length > 0 && (
              <div className="cc-suggest">
                {customerSuggestions.slice(0, 12).map((c) => (
                  <div
                    key={c.id}
                    className="cc-suggest-item"
                    onClick={() => {
                      setCustomerId(c.id);
                      setCustomerPickLabel(safeName(c, `#${c.id}`));
                      setCustomerInput("");
                      setCustomerSuggestions([]);
                      setShowSuggestions(false);
                    }}
                  >
                    <div className="name" dir="auto">
                      {safeName(c, `#${c.id}`)}
                    </div>
                    {(c.phone || c.accountNumber) && (
                      <div className="meta">
                        {c.phone ? `📞 ${c.phone}` : ""}
                        {c.phone && c.accountNumber ? " · " : ""}
                        {c.accountNumber ? `#${c.accountNumber}` : ""}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="cc-field">
            <label>القبضة $$</label>
            <input
              dir="ltr"
              value={amountUSD}
              onChange={(e) => setAmountUSD(e.target.value)}
              placeholder="0.00"
              inputMode="decimal"
            />
          </div>

          <div className="cc-field">
            <label>القبضة LL</label>
            <input
              dir="ltr"
              value={amountLL}
              onChange={(e) => setAmountLL(e.target.value)}
              placeholder="0"
              inputMode="decimal"
            />
          </div>

          <div className="cc-field">
            <label>Method</label>
            <select value={method} onChange={(e) => setMethod(e.target.value)}>
              <option value="CASH">Cash</option>
              <option value="WHISH">Whish</option>
              <option value="CHEQUE">Cheque</option>
              <option value="OTHER">Other</option>
            </select>
          </div>

          <div className="cc-field">
            <label>Reference</label>
            <input
              dir="auto"
              lang="ar"
              value={reference}
              onChange={(e) => setReference(e.target.value)}
              placeholder="Optional (same ref for USD+LL)"
            />
          </div>

          <div className="cc-field">
            <label>الشوفير</label>
            <input
              dir="auto"
              lang="ar"
              value={driverName}
              onChange={(e) => setDriverName(e.target.value)}
              placeholder="اسم الشوفير (اختياري)"
            />
          </div>

          <div className="cc-field cc-wide">
            <label>Notes</label>
            <input
              dir="auto"
              lang="ar"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Optional"
            />
          </div>
        </div>
      </div>

      {/* ================== FILTERS CARD ================== */}
      <div className="cc-card">
        <div className="cc-card-head">
          <div className="cc-card-title">Filters</div>

          <div className="cc-card-actions">
            <button className="btn" onClick={viewFiltered}>
              View
            </button>

            <button className="btn" onClick={printFiltered}>
              Print
            </button>

            <button
              className="btn"
              onClick={() => {
                const next = { ...filters, page: 1 };
                setFilters(next);
                loadList(next);
              }}
            >
              Apply
            </button>

            <button
              className="btn"
              onClick={() => {
                const next = {
                  from: todayYmd(), 
                  to: todayYmd(),
                  q: "",
                  method: "",
                  employeeId: "",
                  page: 1,
                  limit: 200,
                  sortBy: "date",
                  sortDir: "DESC",
                };
                setFilters(next);
                loadList(next);
              }}
            >
              Clear
            </button>
          </div>
        </div>

        <div className="cc-grid cc-grid-filters">
          <div className="cc-field">
            <label>From</label>
            <input
              type="date"
              value={filters.from}
              onChange={(e) => setFilters((p) => ({ ...p, from: e.target.value, page: 1 }))}
            />
          </div>

          <div className="cc-field">
            <label>To</label>
            <input
              type="date"
              value={filters.to}
              onChange={(e) => setFilters((p) => ({ ...p, to: e.target.value, page: 1 }))}
            />
          </div>

          <div className="cc-field">
            <label>Search</label>
            <input
              dir="auto"
              lang="ar"
              value={filters.q}
              onChange={(e) => setFilters((p) => ({ ...p, q: e.target.value, page: 1 }))}
              placeholder="customer / reference / notes / driver"
            />
          </div>

          <div className="cc-field">
            <label>Employee</label>
            <select
              value={filters.employeeId}
              onChange={(e) => setFilters((p) => ({ ...p, employeeId: e.target.value, page: 1 }))}
            >
              <option value="">All</option>
              {employees.map((u) => (
                <option key={u.id} value={String(u.id)}>
                  {safeName(u, u.username || `#${u.id}`)}
                </option>
              ))}
            </select>
          </div>

          <div className="cc-field">
            <label>Method</label>
            <select
              value={filters.method}
              onChange={(e) => setFilters((p) => ({ ...p, method: e.target.value, page: 1 }))}
            >
              <option value="">All</option>
              <option value="CASH">Cash</option>
              <option value="WHISH">Whish</option>
              <option value="CHEQUE">Cheque</option>
              <option value="OTHER">Other</option>
            </select>
          </div>

          <div className="cc-field">
            <label>Sort</label>
            <div className="cc-sortRow">
              <select
                value={filters.sortBy}
                onChange={(e) => setFilters((p) => ({ ...p, sortBy: e.target.value, page: 1 }))}
              >
                <option value="date">Date</option>
                <option value="createdAt">Created</option>
                <option value="amount">Amount</option>
              </select>
              <select
                value={filters.sortDir}
                onChange={(e) => setFilters((p) => ({ ...p, sortDir: e.target.value, page: 1 }))}
              >
                <option value="DESC">DESC</option>
                <option value="ASC">ASC</option>
              </select>
            </div>
          </div>

          <div className="cc-field">
            <label>Rows</label>
            <select
              value={filters.limit}
              onChange={(e) =>
                setFilters((p) => ({ ...p, limit: Number(e.target.value), page: 1 }))
              }
            >
              <option value={25}>25</option>
              <option value={50}>50</option>
              <option value={100}>100</option>
              <option value={200}>200</option>
            </select>
          </div>
        </div>
      </div>

      {/* ================== LIST CARD ================== */}
      <div className="cc-card">
        <div className="cc-card-head">
          <div className="cc-card-title">
            Results: {total} · Page {filters.page} · Page Sum: {fmt(pageSum)}
          </div>

          <div className="cc-card-actions">
            <button
              className="btn"
              disabled={filters.page <= 1 || loading}
              onClick={() => setFilters((p) => ({ ...p, page: p.page - 1 }))}
            >
              Prev
            </button>
            <button
              className="btn"
              disabled={loading || filters.page * filters.limit >= total}
              onClick={() => setFilters((p) => ({ ...p, page: p.page + 1 }))}
            >
              Next
            </button>
          </div>
        </div>

        {loading ? (
          <div className="cc-loading">Loading...</div>
        ) : rows.length === 0 ? (
          <div className="cc-empty">No collections found</div>
        ) : (
          <div className="cc-tableWrap">
            <table className="cc-table">
              <thead>
                <tr>
                  <th style={{ width: 110 }}>Date</th>
                  <th>Customer</th>
                  <th style={{ width: 150 }}>الشوفير</th>
                  <th style={{ width: 170 }}>Employee</th>
                  <th style={{ width: 130 }} className="num">Amount</th>
                  <th style={{ width: 120 }}>Currency</th>
                  <th style={{ width: 110 }}>Method</th>
                  <th style={{ width: 140 }}>Reference</th>
                  <th>Notes</th>
                  <th style={{ width: 120 }}>Receivable</th>
                  <th style={{ width: 150 }}></th>
                </tr>
              </thead>

              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} style={r?.receivableEntryId ? { opacity: 0.75 } : undefined}>
                    <td>{r.date}</td>
                    <td dir="auto">{safeName(r.customer, r.customerId)}</td>
                    <td dir="auto">{r.driverName || "-"}</td>
                    <td dir="auto">{safeName(r.employee, r.employeeId)}</td>
                    <td className="num">{fmt(r.amount)}</td>
                    <td>
                      {r.currency
                        ? r.currency.currencyCode || r.currency.code || r.currency.name
                        : r.currencyId || "-"}
                    </td>
                    <td>{r.method}</td>
                    <td dir="auto">{r.reference || "-"}</td>
                    <td className="notes" dir="auto">{r.notes || "-"}</td>
                    <td>
                      {r?.receivableEntryId ? (
                        <span title={`ReceiptEntry #${r.receivableEntryId}`}>✅ Created</span>
                      ) : (
                        <span>⏳ Not yet</span>
                      )}
                    </td>
                    <td className="actions">
                      {!r?.receivableEntryId && (
                        <button className="btn" onClick={() => setEditingRow(r)}>
                          Edit
                        </button>
                      )}
                      <button className="btn danger" onClick={() => deleteRow(r.id)}>
                        Delete
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {total > 0 && (
          <div className="cc-foot">
            Showing {Math.min(filters.limit, rows.length)} of {total}
          </div>
        )}
      </div>

      {/* ================== ADMIN APPROVALS PANEL ================== */}
      {approvalRequests !== null && (
        <div className="cc-card cc-approvals-card">
          <div className="cc-card-head">
            <div className="cc-card-title">
              Pending Approval Requests
              {approvalRequests.length > 0 && (
                <span className="cc-approvals-badge">{approvalRequests.length}</span>
              )}
            </div>
            <button className="btn" onClick={loadApprovalRequests} disabled={approvalsLoading}>
              {approvalsLoading ? "Loading..." : "Refresh"}
            </button>
          </div>

          {approvalRequests.length === 0 ? (
            <div className="cc-empty">No pending approval requests</div>
          ) : (
            <div className="cc-tableWrap">
              <table className="cc-table">
                <thead>
                  <tr>
                    <th style={{ width: 60 }}>#</th>
                    <th>Customer</th>
                    <th style={{ width: 110 }}>Date</th>
                    <th style={{ width: 130 }} className="num">Amount</th>
                    <th style={{ width: 110 }}>Method</th>
                    <th>Requested By</th>
                    <th style={{ width: 140 }}>Conflicting Entry</th>
                    <th style={{ width: 160 }}></th>
                  </tr>
                </thead>
                <tbody>
                  {approvalRequests.map((r) => (
                    <tr key={r.id} className="cc-approval-row">
                      <td>{r.id}</td>
                      <td dir="auto">{safeName(r.customer, `#${r.customerId}`)}</td>
                      <td>{r.date}</td>
                      <td className="num">{fmt(r.amount)}</td>
                      <td>{r.method}</td>
                      <td dir="auto">
                        {r.requestedBy?.name || r.requestedBy?.username || `#${r.requestedByEmployeeId}`}
                      </td>
                      <td>
                        {r.conflictingEntryId
                          ? `Entry #${r.conflictingEntryId}`
                          : "—"}
                      </td>
                      <td className="actions">
                        <button
                          className="btn primary"
                          style={{ marginRight: 4 }}
                          onClick={() => handleApproveRequest(r.id)}
                        >
                          Approve
                        </button>
                        <button
                          className="btn danger"
                          onClick={() => handleRejectRequest(r.id)}
                        >
                          Reject
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
