// Purchase Invoice Report — every purchase invoice received in a period
// (number, supplier, received date, amount), with its charges (مصروف) and its
// items (qty, size, sqm, FOB / CFR / final cost) shown on demand.
// Backend: reports/purchase-invoice-report.ts
import React, { useCallback, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import * as XLSX from "xlsx";
import { axiosClient } from "../api/axiosClient";
import "./TopCustomersReport.css";
import "./PurchaseInvoiceReport.css";

const fmt = (n, d = 2) =>
  n == null || n === ""
    ? "—"
    : Number(n).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });

const yearStart = () => `${new Date().getFullYear()}-01-01`;
const todayYmd = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const showDate = (ymd) => {
  if (!ymd) return "—";
  const [y, m, d] = ymd.split("-");
  return `${d}/${m}/${y}`;
};

const TYPES = [
  { value: "all", label: "All types" },
  { value: "S", label: "S" },
  { value: "G", label: "G" },
  { value: "SR", label: "SR" },
  { value: "RVR", label: "RVR" },
  { value: "PR", label: "PR (return)" },
];

// "5.5ملم ابيض 170×330 (33)"
const itemLabel = (it) => {
  const type = String(it.itemType || "").toLowerCase();
  const thk = type !== "unit" && it.thickness ? `${Number(it.thickness)}ملم ` : "";
  return `${thk}${it.itemName || ""}`;
};
const sizeLabel = (it) => {
  const type = String(it.itemType || "").toLowerCase();
  if (type === "unit" || type === "sqm" || !it.length || !it.width) return "—";
  return `${Number(it.length)} × ${Number(it.width)}`;
};

// { USD: {value, valueOFR}, EUR: {...} } → "7,000.00 USD · 120.00 EUR"
const currencyText = (byCur, ofr = false) => {
  const parts = Object.entries(byCur || {})
    .map(([cur, v]) => [cur, ofr ? v.valueOFR : v.value])
    .filter(([, v]) => Number(v));
  return parts.length ? parts.map(([cur, v]) => `${fmt(v)} ${cur}`).join(" · ") : "—";
};

export default function PurchaseInvoiceReport() {
  const navigate = useNavigate();
  const [from, setFrom] = useState(yearStart);
  const [to, setTo] = useState(todayYmd);
  const [status, setStatus] = useState("Recieved");
  const [type, setType] = useState("all");
  const [supplier, setSupplier] = useState("");
  const [invoiceNumber, setInvoiceNumber] = useState("");

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");

  // What to show under each invoice: "all" toggles, plus per-invoice opens.
  const [showAllCharges, setShowAllCharges] = useState(false);
  const [showAllItems, setShowAllItems] = useState(false);
  const [open, setOpen] = useState({}); // { [invoiceId]: { charges: bool, items: bool } }

  const load = useCallback(async () => {
    setLoading(true);
    setErr("");
    try {
      const { data } = await axiosClient.get("/reports/purchase-invoices", {
        params: { from, to, status, type, supplier: supplier.trim(), invoiceNumber: invoiceNumber.trim() },
      });
      setData(data);
      setOpen({});
    } catch (e) {
      setErr(e?.response?.data?.message || e?.message || "Failed to load report");
    } finally {
      setLoading(false);
    }
  }, [from, to, status, type, supplier, invoiceNumber]);

  const invoices = useMemo(() => data?.invoices || [], [data]);

  // A per-invoice choice wins over the "show for all" box.
  const isOpen = (id, part) =>
    open[id]?.[part] ?? (part === "charges" ? showAllCharges : showAllItems);
  const toggle = (id, part) =>
    setOpen((o) => ({ ...o, [id]: { ...o[id], [part]: !isOpen(id, part) } }));

  const openInvoice = (id) => navigate("/purchases-invoice", { state: { openPurchaseInvoiceId: id } });

  // Excel: one sheet per level, so it can be filtered/pivoted.
  const exportExcel = useCallback(() => {
    const inv = [
      ["Invoice #", "Supplier Invoice #", "Supplier", "Received Date", "PO Date", "Type", "Status", "Invoice Amount", "Charges", "Items", "Total SQM"],
      ...invoices.map((r) => [
        r.documentNumber, r.supplierInvoiceNumber || "", r.supplierName, r.receivedDate || "", r.poDate || "",
        r.type, r.status, r.amount, currencyText(r.chargesByCurrency), r.items.length, r.totalSqm,
      ]),
      [],
      ["", "", "Total", "", "", "", "", data?.totals?.amount || 0, currencyText(data?.totals?.chargesByCurrency)],
    ];
    const ch = [
      ["Invoice #", "Supplier", "Received Date", "Charge", "Paid To", "Value", "Value OFR", "Currency", "Exch. Rate", "Added to Item Cost", "Shipping", "Shared"],
      ...invoices.flatMap((r) =>
        r.charges.map((c) => [
          r.documentNumber, r.supplierName, r.receivedDate || "", c.chargeName, c.paidTo || "",
          c.value, c.valueOFR, c.currency || "", c.exchangeRate || "",
          c.addToItemCost ? "Yes" : "No", c.shipping ? "Yes" : "No", c.shared ? "Yes" : "No",
        ])
      ),
    ];
    const it = [
      ["Invoice #", "Supplier", "Received Date", "Item", "Type", "Thickness", "Length", "Width", "Quantity", "SQM", "FOB", "CFR", "Final Cost", "Costs in"],
      ...invoices.flatMap((r) =>
        r.items.map((x) => [
          r.documentNumber, r.supplierName, r.receivedDate || "", x.itemName, x.itemType, x.thickness,
          x.length, x.width, x.quantity, x.sqm, x.fob, x.cfr, x.finalCost, x.ofr ? "OFR" : "",
        ])
      ),
    ];
    const wb = XLSX.utils.book_new();
    const add = (rows, name, widths) => {
      const ws = XLSX.utils.aoa_to_sheet(rows);
      ws["!cols"] = widths.map((wch) => ({ wch }));
      XLSX.utils.book_append_sheet(wb, ws, name);
    };
    add(inv, "Invoices", [14, 16, 28, 13, 12, 6, 10, 16, 26, 8, 12]);
    add(ch, "Charges", [14, 28, 13, 28, 28, 12, 12, 9, 10, 10, 9, 8]);
    add(it, "Items", [14, 28, 13, 28, 8, 10, 8, 8, 10, 12, 10, 10, 11, 8]);
    XLSX.writeFile(wb, `purchase_invoice_report_${from}__${to}.xlsx`);
  }, [invoices, data, from, to]);

  return (
    <div className="tcr-wrap">
      <div className="tcr-controls no-print">
        <h2 className="tcr-title">Purchase Invoice Report / تقرير فواتير الشراء</h2>
        <p className="tcr-subtitle">
          Purchase invoices by Received Date. Open the charges (مصروف) or items of any invoice with its buttons,
          or tick the boxes to show them for all invoices.
        </p>

        <div className="tcr-filters">
          <label>
            From
            <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label>
            To
            <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </label>
          <label>
            Status
            <select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="Recieved">Received only</option>
              <option value="all">All (Ordered, Shipped, Received)</option>
            </select>
          </label>
          <label>
            Type
            <select value={type} onChange={(e) => setType(e.target.value)}>
              {TYPES.map((t) => (
                <option key={t.value} value={t.value}>{t.label}</option>
              ))}
            </select>
          </label>
          <label>
            Supplier
            <input
              type="text"
              value={supplier}
              onChange={(e) => setSupplier(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && load()}
              placeholder="Name or account #"
            />
          </label>
          <label>
            Invoice #
            <input
              type="text"
              value={invoiceNumber}
              onChange={(e) => setInvoiceNumber(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && load()}
              placeholder="PV26-…"
              style={{ width: 110 }}
            />
          </label>
          <button className="tcr-btn tcr-btn-load" onClick={load} disabled={loading || !from || !to}>
            {loading ? "Loading…" : "Load Report"}
          </button>
          {invoices.length > 0 && (
            <>
              <button className="tcr-btn tcr-btn-print" onClick={() => window.print()}>Print</button>
              <button className="tcr-btn tcr-btn-excel" onClick={exportExcel}>Export to Excel</button>
            </>
          )}
        </div>

        {invoices.length > 0 && (
          <div className="pir-toggles">
            <label>
              <input type="checkbox" checked={showAllCharges} onChange={(e) => { setShowAllCharges(e.target.checked); setOpen({}); }} />
              Show charges (مصروف) for all invoices
            </label>
            <label>
              <input type="checkbox" checked={showAllItems} onChange={(e) => { setShowAllItems(e.target.checked); setOpen({}); }} />
              Show items for all invoices
            </label>
          </div>
        )}

        {err && <div className="tcr-error">{err}</div>}
      </div>

      <div className="tcr-print-header print-only">
        <div className="tcr-print-title">Purchase Invoice Report</div>
        <div className="tcr-print-meta">
          Received: {showDate(from)} → {showDate(to)}   |   Generated: {new Date().toLocaleDateString("en-GB")}
        </div>
      </div>

      {data && (
        <div className="tcr-table-wrap">
          {invoices.length === 0 ? (
            <div className="tcr-empty no-print">No purchase invoices found for these filters.</div>
          ) : (
            <table className="tcr-table pir-table">
              <thead>
                <tr>
                  <th>Invoice #</th>
                  <th>Supplier</th>
                  <th>Received Date</th>
                  <th>Type</th>
                  <th className="tcr-col-total">Invoice Amount</th>
                  <th className="tcr-col-total">Charges (مصروف)</th>
                  <th className="no-print">Details</th>
                </tr>
              </thead>
              <tbody>
                {invoices.map((r, idx) => {
                  const chOpen = isOpen(r.id, "charges");
                  const itOpen = isOpen(r.id, "items");
                  return (
                    <React.Fragment key={r.id}>
                      <tr className={`pir-inv-row ${idx % 2 === 1 ? "tcr-row-alt" : ""} ${chOpen || itOpen ? "pir-open" : ""}`}>
                        <td>
                          <button className="pir-link" onClick={() => openInvoice(r.id)} title="Open this purchase invoice">
                            {r.documentNumber}
                          </button>
                          {r.supplierInvoiceNumber && (
                            <div className="pir-sub">Supplier inv: {r.supplierInvoiceNumber}</div>
                          )}
                        </td>
                        <td>{r.supplierName}</td>
                        <td style={{ whiteSpace: "nowrap" }}>
                          {showDate(r.receivedDate)}
                          {status === "all" && r.status !== "Recieved" && (
                            <div className="pir-sub pir-warn">{r.status} — not received yet</div>
                          )}
                        </td>
                        <td>{r.type}</td>
                        <td className="tcr-col-total pir-amount">{fmt(r.amount)}</td>
                        <td className="tcr-col-total">{currencyText(r.chargesByCurrency)}</td>
                        <td className="no-print">
                          <div className="pir-actions">
                            <button
                              className={`pir-chip ${chOpen ? "on" : ""}`}
                              onClick={() => toggle(r.id, "charges")}
                              disabled={!r.charges.length}
                            >
                              مصروف ({r.charges.length})
                            </button>
                            <button
                              className={`pir-chip ${itOpen ? "on" : ""}`}
                              onClick={() => toggle(r.id, "items")}
                              disabled={!r.items.length}
                            >
                              Items ({r.items.length})
                            </button>
                          </div>
                        </td>
                      </tr>

                      {chOpen && r.charges.length > 0 && (
                        <tr className="pir-detail-row">
                          <td colSpan={7}>
                            <div className="pir-detail pir-detail-charges">
                              <div className="pir-detail-title">
                                Charges (مصروف) — {r.documentNumber}
                              </div>
                              <table className="pir-sub-table">
                                <thead>
                                  <tr>
                                    <th>Charge</th>
                                    <th>Paid To</th>
                                    <th className="num">Value</th>
                                    <th className="num">Value OFR</th>
                                    <th>Currency</th>
                                    <th>Added to cost</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {r.charges.map((c) => (
                                    <tr key={c.id}>
                                      <td>
                                        {c.chargeName}
                                        {c.shipping && <span className="pir-tag">Shipping</span>}
                                        {c.shared && (
                                          <span className="pir-tag" title={c.sharedInfo || "Share of a shared charge"}>Shared</span>
                                        )}
                                      </td>
                                      <td>{c.paidTo || "—"}</td>
                                      <td className="num">{fmt(c.value)}</td>
                                      <td className="num">{fmt(c.valueOFR)}</td>
                                      <td>{c.currency || "—"}</td>
                                      <td>{c.addToItemCost ? "✓ Yes" : "No"}</td>
                                    </tr>
                                  ))}
                                </tbody>
                                <tfoot>
                                  <tr>
                                    <td colSpan={2}>Total</td>
                                    <td className="num" colSpan={2}>
                                      {currencyText(r.chargesByCurrency)}
                                      {currencyText(r.chargesByCurrency, true) !== currencyText(r.chargesByCurrency) && (
                                        <div className="pir-sub">OFR: {currencyText(r.chargesByCurrency, true)}</div>
                                      )}
                                    </td>
                                    <td colSpan={2} />
                                  </tr>
                                </tfoot>
                              </table>
                            </div>
                          </td>
                        </tr>
                      )}

                      {itOpen && r.items.length > 0 && (
                        <tr className="pir-detail-row">
                          <td colSpan={7}>
                            <div className="pir-detail pir-detail-items">
                              <div className="pir-detail-title">
                                Items — {r.documentNumber}
                                {r.type === "G" && <span className="pir-tag">costs in OFR</span>}
                              </div>
                              <table className="pir-sub-table">
                                <thead>
                                  <tr>
                                    <th>Item</th>
                                    <th className="num">Quantity</th>
                                    <th className="num">Length × Width</th>
                                    <th className="num">SQM</th>
                                    <th className="num">FOB</th>
                                    <th className="num">CFR</th>
                                    <th className="num">Final Cost</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {r.items.map((x) => (
                                    <tr key={x.id}>
                                      <td dir="auto">
                                        {itemLabel(x)}
                                        <span className="pir-tag">{x.itemType}</span>
                                      </td>
                                      <td className="num">{fmt(x.quantity)}</td>
                                      <td className="num">{sizeLabel(x)}</td>
                                      <td className="num">{fmt(x.sqm)}</td>
                                      <td className="num">{fmt(x.fob)}</td>
                                      <td className="num">{fmt(x.cfr)}</td>
                                      <td className="num pir-final">{fmt(x.finalCost)}</td>
                                    </tr>
                                  ))}
                                </tbody>
                                <tfoot>
                                  <tr>
                                    <td>Total</td>
                                    <td className="num">{fmt(r.totalQty)}</td>
                                    <td />
                                    <td className="num">{fmt(r.totalSqm)}</td>
                                    <td colSpan={3} />
                                  </tr>
                                </tfoot>
                              </table>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="tcr-totals-row">
                  <td colSpan={4} className="tcr-totals-label">
                    Total — {data.totals.count} invoice{data.totals.count !== 1 ? "s" : ""}
                  </td>
                  <td className="tcr-col-total">{fmt(data.totals.amount)}</td>
                  <td className="tcr-col-total">{currencyText(data.totals.chargesByCurrency)}</td>
                  <td className="no-print" />
                </tr>
              </tfoot>
            </table>
          )}
        </div>
      )}
    </div>
  );
}
