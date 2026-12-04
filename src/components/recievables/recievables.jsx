// src/recievables/AccountingPage.jsx
import React, { useState, useEffect, useRef } from "react";
import "./recievables.css";
import NewRecordModal from "./newRecord";
import EditRecordModal from "./editRecordModal";
import NotificationModal from "./NotificationModal";
import { axiosClient } from "../api/axiosClient";
import RctPaper from "./rctPreview";
import { createSocket } from "../api/socketClient";
import StatementModal from "../pos-system/Components/StatementModal";
import { hasPerm } from "../auth/authz";
import { isPastEditWindow, useEditLockEnabled } from "../hooks/useEditLock";
import { useNavigate, useLocation } from "react-router-dom";
import {
  LOCK_HEARTBEAT_MS,
  acquireReceivableLock,
  cancelReceivableLockRelease,
  heartbeatReceivableLock,
  lockErrorMessage,
  releaseReceivableLock,
  releaseReceivableLockOnUnload,
  scheduleReceivableLockRelease,
} from "../cash-collection/receivableLock";
import DailyReceivablesModal from "./DailyReceivablesModal";
import { useTranslation } from "../hooks/useTranslation";

// ✅ MUST MATCH ViewCashflowModal
const DRAFT_KEY = "__receivables_create_draft__";

const AccountingPage = () => {
  const { t, language } = useTranslation(); // ✅ use language for stable dependency
  const navigate = useNavigate();
  const location = useLocation();

  const [isNewModalOpen, setIsNewModalOpen] = useState(false);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [selectedRow, setSelectedRow] = useState(null);
  const [selectedRowIndex, setSelectedRowIndex] = useState(null);
  const [data, setData] = useState([]);
  const [filteredData, setFilteredData] = useState([]);
  const [searchTerm, setSearchTerm] = useState("");
  const [filterCustomer, setFilterCustomer] = useState("");
  const [filterCashNumber, setFilterCashNumber] = useState("");
  const [filterDateFrom, setFilterDateFrom] = useState("");
  const [filterDateTo, setFilterDateTo] = useState("");
  const [total, setTotal] = useState(0);
  const [nextOffset, setNextOffset] = useState(200);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState(null);
  const [notification, setNotification] = useState(null);
  const [receiptPreviewRecord, setReceiptPreviewRecord] = useState(null);

  const [newlyAddedIds, setNewlyAddedIds] = useState(new Set());

  const PAGE_SIZE = 200;

  const [isStatementOpen, setIsStatementOpen] = useState(false);
  const [stmtCustomerId, setStmtCustomerId] = useState(null);
  const [stmtCustomerName, setStmtCustomerName] = useState("");
  const [stmtDefaultDate, setStmtDefaultDate] = useState(null);

  // ✅ Daily Receivables Modal
  const [isDailyReceivablesOpen, setIsDailyReceivablesOpen] = useState(false);


  // ✅ incoming draft from CashCollections preview
  const [incomingDraft, setIncomingDraft] = useState(null);
  // Create Receivable lock held by this tab while the draft form is open.
  const [lockToken, setLockToken] = useState(null);
  const lockLostRef = useRef(null);

  const canCreate = hasPerm("recievables.create");
  const canUpdate = hasPerm("recievables.update");
  const canDelete = hasPerm("recievables.delete");
  // Settings → POS Controls: receivables dated 2+ days ago can't be edited.
  const editLockEnabled = useEditLockEnabled();
  const selectedEditLocked =
    editLockEnabled &&
    selectedRowIndex !== null &&
    isPastEditWindow(filteredData[selectedRowIndex]?.date);

  const openNewModal = () => setIsNewModalOpen(true);
  const closeNewModal = () => {
    setIsNewModalOpen(false);
    // keep incomingDraft unless you want to clear it
    // setIncomingDraft(null);
  };

  const openEditModal = () => {
    if (selectedRowIndex === null) {
      setNotification({
        type: "error",
        message: t("receivables.page.errors.selectRowToEdit"),
      });
      return;
    }
    const sel = filteredData[selectedRowIndex];
    if (selectedEditLocked) return;
    setSelectedRow({
      id: sel.id,
      customer: {
        id: sel.customerAccountId,
        name: sel.customerName,
      },
      date: sel.date,
      invoiceId: sel.refInvoice,
      type: sel.type,
      details: [
        {
          cashNumber: sel.cashNumber,
          currency: sel.currency,
          exchangeRate: sel.exchangeRate,
          amountExchanged: sel.amountExchanged,
          comments: sel.comments,
          pmtType: sel.pmtType,
        },
      ],
    });
    setIsEditModalOpen(true);
  };

  const closeEditModal = () => {
    setIsEditModalOpen(false);
    setSelectedRow(null);
    setSelectedRowIndex(null);
  };

  const openDeleteModal = () => {
    if (selectedRowIndex === null) {
      setNotification({
        type: "error",
        message: t("receivables.page.errors.selectRowToDelete"),
      });
      return;
    }
    setIsDeleteModalOpen(true);
  };

  const closeDeleteModal = () => setIsDeleteModalOpen(false);

  const handleDelete = async () => {
    const id = filteredData[selectedRowIndex].id;
    try {
      await axiosClient.delete(`/recievables/${id}`);
      setNotification({
        type: "success",
        message: t("receivables.page.messages.deletedSuccessfully"),
      });
      setSelectedRowIndex(null);
      closeDeleteModal();
    } catch {
      setNotification({
        type: "error",
        message: t("receivables.page.errors.deleteFailed"),
      });
    }
  };

  const openStatement = () => {
    if (selectedRowIndex === null) {
      setNotification({
        type: "error",
        message: t("receivables.page.errors.selectRowToOpenStatement"),
      });
      return;
    }

    const sel = filteredData[selectedRowIndex];
    const cid = sel?.customerAccountId;

    if (!cid) {
      setNotification({
        type: "error",
        message: t("receivables.page.errors.selectedRowNoCustomerId"),
      });
      return;
    }

    setStmtCustomerId(cid);
    setStmtCustomerName(sel?.customerName || "");
    setStmtDefaultDate(null);

    setIsStatementOpen(true);
  };

  const handleViewJournalVoucher = async () => {
    if (selectedRowIndex === null) {
      setNotification({
        type: "error",
        message: t("receivables.page.errors.selectReceiptEntryFirst"),
      });
      return;
    }

    const selectedEntry = filteredData[selectedRowIndex];
    const receiptEntryId = selectedEntry.id;

    if (!receiptEntryId) {
      setNotification({
        type: "error",
        message: t("receivables.page.errors.selectedEntryNoId"),
      });
      return;
    }

    try {
      const response = await axiosClient.get(
        `/recievables/${receiptEntryId}/journal-voucher`
      );
      const respData = response.data;

      if (!respData.journalVoucher) {
        setNotification({
          type: "info",
          message: t("receivables.page.messages.noJournalVoucherFound"),
        });
        return;
      }

      navigate(`/journal-voucher/${respData.journalVoucher.id}`);
    } catch (error) {
      console.error("Error fetching journal voucher:", error);
      setNotification({
        type: "error",
        message:
          error?.response?.data?.message ||
          t("receivables.page.errors.failedFetchJournalVoucher"),
      });
    }
  };

  // ✅ Open Daily Receivables Modal
  const openDailyReceivables = () => setIsDailyReceivablesOpen(true);

  // ✅ detect draft coming from CashCollections preview
  useEffect(() => {
    let draft = location.state?.draft || null;

    if (!draft) {
      try {
        const raw = sessionStorage.getItem(DRAFT_KEY);
        if (raw) draft = JSON.parse(raw);
      } catch (err) {
        console.warn("🧾 [Receivables] failed to parse draft:", err);
      }
    }

    if (!draft || !draft?.rows?.length) return;

    if (!canCreate) {
      setNotification({
        type: "error",
        message: t("receivables.page.errors.noPermissionCreate"),
      });
      return;
    }

    // The Cash Collections button takes the lock before coming here; if this
    // draft somehow arrived without one, take it now (or refuse).
    const openWithLock = async () => {
      let token = draft.lockToken || null;
      if (!token) {
        try {
          token = await acquireReceivableLock();
        } catch (e) {
          setNotification({ type: "error", message: lockErrorMessage(e) });
          return;
        }
      }
      setLockToken(token);
      setIncomingDraft(draft);
      setIsNewModalOpen(true);
    };
    openWithLock();

    try {
      sessionStorage.removeItem(DRAFT_KEY);
    } catch {}

    try {
      navigate(location.pathname, { replace: true, state: {} });
    } catch {}
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // run once on mount

  // Keep the Create Receivable lock alive while the form is open; release it
  // when leaving (delayed + cancellable, see scheduleReceivableLockRelease).
  const endReceivableLock = () => {
    if (!lockToken) return;
    releaseReceivableLock(lockToken);
    setLockToken(null);
  };

  lockLostRef.current = (message) => {
    setLockToken(null);
    closeNewModal();
    navigate("/cash-collections", { state: { fromReceivables: true, error: message } });
  };

  useEffect(() => {
    if (!lockToken) return;
    cancelReceivableLockRelease(lockToken);

    const beat = () =>
      heartbeatReceivableLock(lockToken).catch((e) => {
        if (e?.response?.status === 409) lockLostRef.current?.(lockErrorMessage(e));
      });
    beat();
    const id = setInterval(beat, LOCK_HEARTBEAT_MS);

    const onUnload = () => releaseReceivableLockOnUnload(lockToken);
    window.addEventListener("pagehide", onUnload);

    return () => {
      clearInterval(id);
      window.removeEventListener("pagehide", onUnload);
      scheduleReceivableLockRelease(lockToken);
    };
  }, [lockToken]);

  const formatRows = (rows) =>
    (rows || []).map((v) => ({
      id: v.id,
      date: v.date.slice(0, 10),
      customerName: v.customerName,
      customerAccountId: v.customerid,
      currency: v.currency,
      exchangeRate: v.exchangeRate,
      cashNumber: v.cashNumber,
      amountExchanged: v.amountExchanged,
      refInvoice: v.invoiceId,
      invoiceNumber: v.jvNumber,
      pmtType: v.pmtType,
      comments: v.comments,
      rct: v.jvNumber,
      type: v.type,
    }));

  const loadMore = async () => {
    if (loadingMore) return;
    setLoadingMore(true);
    try {
      const params = { limit: PAGE_SIZE, offset: nextOffset };
      if (filterCustomer.trim()) params.customer = filterCustomer.trim();
      if (filterCashNumber.trim()) params.cashNumber = filterCashNumber.trim();
      if (filterDateFrom) params.dateFrom = filterDateFrom;
      if (filterDateTo) params.dateTo = filterDateTo;
      const res = await axiosClient.get(`/recievables/v1/summary`, { params });
      const { data: rows } = res.data;
      const formatted = formatRows(rows);
      setData((prev) => [...prev, ...formatted]);
      setNextOffset((prev) => prev + PAGE_SIZE);
    } catch (err) {
      console.error("loadMore error:", err);
    } finally {
      setLoadingMore(false);
    }
  };

  // ✅ FIXED: do NOT depend on `t` (which may change every render)
  // Use `language` instead (only changes when language changes).
  useEffect(() => {
    let socket;

    const fetchData = async () => {
      try {
        const res = await axiosClient.get(`/recievables/v1/summary`, {
          params: { limit: PAGE_SIZE, offset: 0 },
        });
        const { data: rows, total: serverTotal } = res.data;
        const formatted = formatRows(rows);
        setData(formatted);
        setFilteredData(formatted);
        setTotal(serverTotal);
        setNextOffset(PAGE_SIZE);
      } catch (err) {
        console.error("🚨 fetchData error:", err);
        setError(err?.message || t("receivables.page.errors.failedLoadData"));
        setNotification({
          type: "error",
          message: err?.response?.data?.message || err?.message,
        });
      } finally {
        setLoading(false);
      }
    };

    fetchData();

    try {
      socket = createSocket();

      socket.on("connect", () => {
        console.log("✅ Socket connected for receivables");
      });

      socket.on("connect_error", (err) => {
        console.warn("Socket connection error:", err);
      });

      socket.on("recievables", (updated) => {
        const fmt = formatRows(updated);
        const fmtMap = new Map(fmt.map((item) => [item.id, item]));

        setTotal(fmt.length);

        setData((prevData) => {
          const prevIds = new Set(prevData.map((item) => item.id));

          // Only treat an entry as "new" if its id is higher than every id
          // currently loaded — otherwise it's just an unloaded pagination page.
          const maxLoadedId = prevData.length
            ? Math.max(...prevData.map((item) => item.id))
            : -Infinity;
          const newItems = fmt.filter(
            (item) => !prevIds.has(item.id) && item.id > maxLoadedId,
          );

          if (newItems.length > 0) {
            setNewlyAddedIds(new Set(newItems.map((item) => item.id)));
            setTimeout(() => setNewlyAddedIds(new Set()), 5000);
          }

          // Update or remove existing items; prepend new ones
          const updatedExisting = prevData
            .filter((item) => fmtMap.has(item.id))
            .map((item) => fmtMap.get(item.id));
          return [...newItems, ...updatedExisting];
        });
      });
    } catch (err) {
      console.warn("Socket.io not available:", err);
    }

    return () => {
      if (socket) socket.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [language]); // ✅ FIX (was [t])

  const formatNumberWithCommas = (n) =>
    n != null ? Number(n).toLocaleString("en-US") : "";

  const handleSearch = (e) => setSearchTerm(e.target.value);

  const clearFilters = () => {
    setFilterCustomer("");
    setFilterCashNumber("");
    setFilterDateFrom("");
    setFilterDateTo("");
    setSearchTerm("");
  };

  const hasActiveFilters = filterCustomer || filterCashNumber || filterDateFrom || filterDateTo;

  const searchAbortRef = useRef(null);
  const filterMountRef = useRef(true);

  // Server-side filter fetch — runs whenever any of the 4 filter fields change
  useEffect(() => {
    if (filterMountRef.current) {
      filterMountRef.current = false;
      return;
    }
    const timer = setTimeout(async () => {
      setSelectedRowIndex(null);
      setLoading(true);
      try {
        const params = { limit: PAGE_SIZE, offset: 0 };
        if (filterCustomer.trim()) params.customer = filterCustomer.trim();
        if (filterCashNumber.trim()) params.cashNumber = filterCashNumber.trim();
        if (filterDateFrom) params.dateFrom = filterDateFrom;
        if (filterDateTo) params.dateTo = filterDateTo;
        const res = await axiosClient.get(`/recievables/v1/summary`, { params });
        const { data: rows, total: serverTotal } = res.data;
        const formatted = formatRows(rows);
        setData(formatted);
        setFilteredData(formatted);
        setTotal(serverTotal);
        setNextOffset(PAGE_SIZE);
      } catch (err) {
        console.error("filter fetch error:", err);
      } finally {
        setLoading(false);
      }
    }, 300);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterCustomer, filterCashNumber, filterDateFrom, filterDateTo]);

  // Client-side search term filter on loaded data
  useEffect(() => {
    const norm = (v) => String(v ?? "").toLowerCase();
    const term = (searchTerm || "").trim();

    if (!term) {
      setFilteredData(data);
      return;
    }

    const tt = norm(term);
    const result = data.filter(
      (r) =>
        norm(r.customerName).includes(tt) ||
        norm(r.refInvoice).includes(tt) ||
        norm(r.invoiceNumber).includes(tt) ||
        norm(r.comments).includes(tt) ||
        norm(r.pmtType).includes(tt)
    );

    setFilteredData(result);

    if (term.length < 2) return;

    const timeout = setTimeout(async () => {
      if (searchAbortRef.current) searchAbortRef.current.abort();
      const controller = new AbortController();
      searchAbortRef.current = controller;

      setSearching(true);
      try {
        const resp = await axiosClient.get(`/journal-vouchers/v1/jv/search`, {
          params: { q: term, limit: 50, page: 1 },
          signal: controller.signal,
        });

        const jvRows = Array.isArray(resp.data?.data) ? resp.data.data : [];
        const jvSet = new Set(
          jvRows
            .map((r) => (r.jvNumber || "").toString().toLowerCase())
            .filter(Boolean)
        );

        const byServer = result.filter((r) =>
          jvSet.has((r.invoiceNumber || "").toLowerCase())
        );

        setFilteredData(byServer.length ? byServer : result);
      } catch (err) {
        if (err?.code === "ERR_CANCELED") return;
        if (err?.name === "CanceledError") return;
        console.warn("Server search failed, using local filter:", err);
      } finally {
        setSearching(false);
      }
    }, 300);

    return () => clearTimeout(timeout);
  }, [searchTerm, data]);

  const handlePreviewReceipt = (record) => setReceiptPreviewRecord(record);

  return (
    <>
      <div className="accounting-container">
        <div className="accounting-section top-section">
          <div className="top-toolbar">
            <div className="rct-filters">
              <input
                type="text"
                placeholder="Customer name…"
                className="rct-filter-input"
                value={filterCustomer}
                onChange={(e) => setFilterCustomer(e.target.value)}
              />
              <input
                type="text"
                placeholder="Cash number…"
                className="rct-filter-input"
                value={filterCashNumber}
                onChange={(e) => setFilterCashNumber(e.target.value)}
              />
              <label className="rct-filter-label">From</label>
              <input
                type="date"
                className="rct-filter-input rct-filter-date"
                value={filterDateFrom}
                onChange={(e) => setFilterDateFrom(e.target.value)}
              />
              <label className="rct-filter-label">To</label>
              <input
                type="date"
                className="rct-filter-input rct-filter-date"
                value={filterDateTo}
                onChange={(e) => setFilterDateTo(e.target.value)}
              />
              {hasActiveFilters && (
                <button className="rct-filter-clear" onClick={clearFilters} title="Clear all filters">
                  ✕ Clear
                </button>
              )}
              <span className="rct-filter-count">
                {filteredData.length} / {data.length} / {total}
              </span>
            </div>

            <div className="button-group">
              {canCreate && (
                <button className="action-button" onClick={openNewModal}>
                  {t("receivables.page.buttons.new")}
                </button>
              )}

              {canUpdate && !selectedEditLocked && (
                <button className="action-button" onClick={openEditModal}>
                  {t("common.edit")}
                </button>
              )}

              {canDelete && (
                <button className="delete-button" onClick={openDeleteModal}>
                  {t("common.delete")}
                </button>
              )}

              <button
                className="action-button-stmt"
                onClick={openStatement}
                title={
                  selectedRowIndex === null
                    ? t("receivables.page.titles.selectRowFirst")
                    : t("receivables.page.titles.openStatementForSelectedCustomer")
                }
              >
                {t("receivables.page.buttons.statementShort")}
              </button>

              <button
                className="action-button-jv"
                onClick={handleViewJournalVoucher}
                title={
                  selectedRowIndex === null
                    ? t("receivables.page.titles.selectReceiptEntryFirst")
                    : t("receivables.page.titles.viewJournalVoucherForSelectedEntry")
                }
              >
                {t("receivables.page.buttons.viewJv")}
              </button>

              <button
                className="action-button-daily"
                onClick={openDailyReceivables}
                title={t("receivables.page.titles.viewDailyReceivables")}
              >
                {t("receivables.page.buttons.dailyReport")}
              </button>

            </div>
          </div>

          {loading ? (
            <p>{t("receivables.page.loadingData")}</p>
          ) : error ? (
            <p className="error-text">{error}</p>
          ) : (
            <>
              {searching && (
                <div className="searching-hint">
                  {t("receivables.page.searching")}
                </div>
              )}

              <table className="accounting-table">
                <thead>
                  <tr>
                    <th>{t("common.select")}</th>
                    <th>{t("receivables.page.table.customerName")}</th>
                    <th>{t("receivables.page.table.date")}</th>
                    <th>{t("receivables.page.table.cashNumber")}</th>
                    <th>{t("receivables.page.table.currencyShort")}</th>
                    <th>{t("receivables.page.table.exchangeRateShort")}</th>
                    <th>{t("receivables.page.table.amountEx")}</th>
                    <th>{t("receivables.page.table.refInvoice")}</th>
                    <th>{t("receivables.page.table.jvNumber")}</th>
                    <th>{t("receivables.page.table.paymentType")}</th>
                    <th>{t("receivables.page.table.comments")}</th>
                    <th>{t("receivables.page.table.rct")}</th>
                  </tr>
                </thead>

                <tbody>
                  {filteredData.map((row, idx) => {
                    const hasGlow = newlyAddedIds.has(row.id);

                    return (
                      <tr key={row.id} className={hasGlow ? "newly-added" : ""}>
                        <td>
                          <input
                            type="radio"
                            name="selectedRow"
                            checked={selectedRowIndex === idx}
                            onChange={() => setSelectedRowIndex(idx)}
                            aria-label={t("receivables.page.table.selectRowAria")}
                          />
                        </td>
                        <td>{row.customerName}</td>
                        <td>{row.date}</td>
                        <td>{formatNumberWithCommas(row.cashNumber)}</td>
                        <td>{row.currency}</td>
                        <td>{row.exchangeRate}</td>
                        <td>{formatNumberWithCommas(row.amountExchanged)}</td>
                        <td>{row.refInvoice}</td>
                        <td>{row.invoiceNumber}</td>
                        <td>{row.pmtType}</td>
                        <td>{row.comments}</td>
                        <td>
                          <button
                            className="receipt-preview-button"
                            onClick={() => handlePreviewReceipt(row)}
                          >
                            {t("receivables.page.buttons.receipt")}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>

              {data.length < total && (
                <div className="rct-load-more">
                  <button
                    className="rct-load-more-btn"
                    onClick={loadMore}
                    disabled={loadingMore}
                  >
                    {loadingMore
                      ? "Loading…"
                      : `Load More (${total - data.length} remaining)`}
                  </button>
                </div>
              )}
            </>
          )}
        </div>

        {isNewModalOpen && (
          <NewRecordModal
            onClose={() => {
              endReceivableLock();
              closeNewModal();
              // Opened from Cash Collections: Cancel goes straight back too.
              if (incomingDraft) navigate("/cash-collections", { state: { fromReceivables: true } });
            }}
            onFailed={
              incomingDraft
                ? (message, created) => {
                    endReceivableLock();
                    closeNewModal();
                    navigate("/cash-collections", {
                      state: {
                        fromReceivables: true,
                        error: message || "Failed to save",
                        createdCount: created?.length ?? 0,
                      },
                    });
                  }
                : undefined
            }
            onSave={(created) => {
              endReceivableLock();
              closeNewModal();
              // Opened from Cash Collections' "create receivable": go straight back.
              if (incomingDraft) {
                navigate("/cash-collections", {
                  state: { fromReceivables: true, createdCount: created?.length ?? 0 },
                });
              }
            }}
            prefillDraft={incomingDraft}
            draft={incomingDraft}
          />
        )}

        {isEditModalOpen && selectedRow && (
          <EditRecordModal
            selectedRow={selectedRow}
            onClose={closeEditModal}
            onSave={() => closeEditModal()}
          />
        )}

        {isDeleteModalOpen && (
          <NotificationModal
            type="warning"
            message={t("receivables.page.confirmDeleteMessage")}
            onClose={closeDeleteModal}
            onConfirm={handleDelete}
            confirmLabel={t("common.yes")}
            cancelLabel={t("common.no")}
          />
        )}

        {notification && (
          <NotificationModal
            type={notification.type}
            message={notification.message}
            onClose={() => setNotification(null)}
          />
        )}
      </div>

      {receiptPreviewRecord && (
        <RctPaper
          record={receiptPreviewRecord}
          onClose={() => setReceiptPreviewRecord(null)}
        />
      )}

      <StatementModal
        isOpen={isStatementOpen}
        onClose={() => setIsStatementOpen(false)}
        customerId={stmtCustomerId}
        defaultDate={stmtDefaultDate}
        customerName={stmtCustomerName}
      />

      <DailyReceivablesModal
        isOpen={isDailyReceivablesOpen}
        onClose={() => setIsDailyReceivablesOpen(false)}
      />


    </>
  );
};

export default AccountingPage;
