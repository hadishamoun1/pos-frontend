// "What changed" panel for one Activity Log entry.
//
// Understands the change formats the backend records:
//   • flat diff            { field: {from, to} }                 (receivables, purchase invoices)
//   • invoice              { header, items: {added, removed, modified} }
//   • journal voucher      { header, lines: {added, removed, modified} }
import React from "react";

const FIELD_LABELS = {
  // header / general
  date: "Date",
  invoiceType: "Invoice Type",
  jvType: "Voucher Type",
  customerId: "Customer",
  supplierId: "Supplier",
  accountId: "Account",
  grandTotal: "Grand Total",
  discount: "Discount",
  notes: "Notes",
  currency: "Currency",
  exchangeRate: "Exchange Rate",
  amountExchanged: "Amount",
  cashNumber: "Cash #",
  comments: "Comments",
  type: "Type",
  pmtType: "Payment Type",
  totalDebit: "Total Debit",
  totalCredit: "Total Credit",
  // lines / items
  description: "Description",
  debit: "Debit",
  credit: "Credit",
  debitUSD: "Debit (USD)",
  creditUSD: "Credit (USD)",
  docNbr: "Doc #",
  sqm: "SQM",
  quantity: "Quantity",
  unitPrice: "Unit Price",
  totalAmount: "Total",
  length: "Length",
  width: "Width",
  sheetsPerBox: "Sheets / Box",
};

const JV_TYPES = { S: "S — Standard", G: "G", SR: "SR — Sales Return" };

export const fieldLabel = (f) =>
  FIELD_LABELS[f] ??
  String(f)
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/^./, (c) => c.toUpperCase());

const isDateField = (f) => f === "date" || /Date$/.test(f);

export function fmtValue(v, field) {
  if (v === null || v === undefined || v === "") return <span className="chg-empty">empty</span>;
  if (field === "jvType" && JV_TYPES[v]) return JV_TYPES[v];
  if (isDateField(field) && /^\d{4}-\d{2}-\d{2}/.test(String(v))) {
    const [y, m, d] = String(v).slice(0, 10).split("-").map(Number);
    return new Date(y, m - 1, d).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
  }
  if (typeof v === "number" || (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v) && field !== "cashNumber" && field !== "docNbr")) {
    return Number(v).toLocaleString("en-US", { maximumFractionDigits: 4 });
  }
  if (typeof v === "boolean") return v ? "Yes" : "No";
  return String(v);
}

// ── Building blocks ──────────────────────────────────────────────────
function Before({ value, field }) {
  return <span className="chg-before">{fmtValue(value, field)}</span>;
}
function After({ value, field }) {
  return <span className="chg-after">{fmtValue(value, field)}</span>;
}

function Section({ tone = "neutral", icon, title, count, children }) {
  return (
    <section className={`chg-section chg-${tone}`}>
      <header className="chg-section-head">
        <span className="chg-section-icon">{icon}</span>
        <span className="chg-section-title">{title}</span>
        {count != null && <span className="chg-count">{count}</span>}
      </header>
      {children}
    </section>
  );
}

function FieldTable({ diff }) {
  const entries = Object.entries(diff || {}).filter(([, d]) => d && typeof d === "object" && "from" in d);
  if (!entries.length) return null;
  return (
    <table className="chg-table chg-fields">
      <thead>
        <tr>
          <th>Field</th>
          <th>Before</th>
          <th aria-hidden="true" />
          <th>After</th>
        </tr>
      </thead>
      <tbody>
        {entries.map(([field, d]) => (
          <tr key={field}>
            <td className="chg-field-name">{fieldLabel(field)}</td>
            <td><Before value={d.from} field={field} /></td>
            <td className="chg-arrow">→</td>
            <td><After value={d.to} field={field} /></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// Cell for a modified row: unchanged → plain, changed → old struck + new.
function DiffCell({ row, field, numeric }) {
  const d = row.changes?.[field];
  return (
    <td className={`${numeric ? "num" : ""} ${d ? "chg-cell-changed" : ""}`}>
      {d ? (
        <span className="chg-inline">
          <Before value={d.from} field={field} />
          <After value={d.to} field={field} />
        </span>
      ) : (
        fmtValue(row[field], field)
      )}
    </td>
  );
}

// ── Journal voucher lines ────────────────────────────────────────────
const JV_COLS = [
  { f: "description", label: "Description" },
  { f: "currency", label: "Cur." },
  { f: "debit", label: "Debit", numeric: true },
  { f: "credit", label: "Credit", numeric: true },
  { f: "debitUSD", label: "Debit USD", numeric: true },
  { f: "creditUSD", label: "Credit USD", numeric: true },
];

function JvLinesTable({ rows, mode }) {
  // Hide the USD columns when every row has zero there.
  const cols = JV_COLS.filter(
    (c) =>
      !/USD$/.test(c.f) ||
      rows.some((r) => Number(r[c.f]) || r.changes?.[c.f])
  );
  return (
    <table className={`chg-table chg-lines chg-lines-${mode}`}>
      <thead>
        <tr>
          <th>Account / Party</th>
          {cols.map((c) => (
            <th key={c.f} className={c.numeric ? "num" : ""}>{c.label}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={i}>
            <td className="chg-party">
              {r.partyType && <span className="chg-party-type">{r.partyType}</span>}
              {r.party}
            </td>
            {cols.map((c) =>
              mode === "modified" ? (
                <DiffCell key={c.f} row={r} field={c.f} numeric={c.numeric} />
              ) : (
                <td key={c.f} className={c.numeric ? "num" : ""}>{fmtValue(r[c.f], c.f)}</td>
              )
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// ── Invoice items ────────────────────────────────────────────────────
const itemName = (it) => {
  const bits = [it.name ?? `Batch #${it.batchId}`];
  if (it.thickness != null) bits.push(`${it.thickness}mm`);
  if (it.length != null && it.width != null) bits.push(`${it.length}×${it.width}`);
  if (it.sheetsPerBox != null) bits.push(`${it.sheetsPerBox} sht/box`);
  return bits;
};

function ItemsTable({ rows }) {
  return (
    <table className="chg-table chg-lines">
      <thead>
        <tr>
          <th>Item</th>
          <th className="num">Quantity</th>
          <th className="num">SQM</th>
          <th className="num">Unit Price</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((it, i) => {
          const [name, ...meta] = itemName(it);
          return (
            <tr key={i}>
              <td className="chg-party">
                {name}
                {meta.length > 0 && <span className="chg-meta">{meta.join(" · ")}</span>}
              </td>
              <td className="num">{fmtValue(it.quantity, "quantity")}</td>
              <td className="num">{fmtValue(it.sqm, "sqm")}</td>
              <td className="num">{fmtValue(it.unitPrice, "unitPrice")}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function ModifiedItemsTable({ rows }) {
  return (
    <table className="chg-table chg-fields">
      <thead>
        <tr>
          <th>Item</th>
          <th>Field</th>
          <th>Before</th>
          <th aria-hidden="true" />
          <th>After</th>
        </tr>
      </thead>
      <tbody>
        {rows.flatMap((it, i) => {
          const entries = Object.entries(it.changes || {});
          const [name, ...meta] = itemName(it);
          return entries.map(([field, d], j) => (
            <tr key={`${i}-${field}`} className={j === 0 && i > 0 ? "chg-group-start" : ""}>
              {j === 0 && (
                <td rowSpan={entries.length} className="chg-party">
                  {name}
                  {meta.length > 0 && <span className="chg-meta">{meta.join(" · ")}</span>}
                </td>
              )}
              <td className="chg-field-name">{fieldLabel(field)}</td>
              <td><Before value={d.from} field={field} /></td>
              <td className="chg-arrow">→</td>
              <td><After value={d.to} field={field} /></td>
            </tr>
          ));
        })}
      </tbody>
    </table>
  );
}

// ── Panel ────────────────────────────────────────────────────────────
export function hasChanges(changes) {
  if (!changes || typeof changes !== "object") return false;
  return Object.keys(changes).length > 0;
}

// Short chips for the log row: "3 fields", "+1 line", "−2 items", "~1 line".
export function changeChips(changes) {
  if (!hasChanges(changes)) return [];
  const chips = [];
  const plural = (n, w) => `${n} ${w}${n > 1 ? "s" : ""}`;
  const structured = changes.header || changes.items || changes.lines;
  const fields = structured ? changes.header : changes;
  const nFields = fields ? Object.values(fields).filter((d) => d && typeof d === "object" && "from" in d).length : 0;
  if (nFields) chips.push({ tone: "modified", text: `${plural(nFields, "field")} changed` });
  for (const [key, word] of [["lines", "line"], ["items", "item"]]) {
    const g = changes[key];
    if (!g) continue;
    if (g.added?.length) chips.push({ tone: "added", text: `+${plural(g.added.length, word)}` });
    if (g.removed?.length) chips.push({ tone: "removed", text: `−${plural(g.removed.length, word)}` });
    if (g.modified?.length) chips.push({ tone: "modified", text: `${plural(g.modified.length, word)} edited` });
  }
  return chips;
}

export default function ChangeDetail({ changes }) {
  if (!hasChanges(changes)) {
    return <div className="chg-panel chg-none">No field-level changes were recorded for this action.</div>;
  }
  const structured = changes.header !== undefined || changes.items !== undefined || changes.lines !== undefined;
  const header = structured ? changes.header : changes;
  const { items, lines } = changes;
  const headerCount = header ? Object.keys(header).length : 0;

  return (
    <div className="chg-panel">
      {headerCount > 0 && (
        <Section icon="✎" title={structured ? "Document details" : "Changed fields"} count={headerCount}>
          <FieldTable diff={header} />
        </Section>
      )}

      {lines?.modified?.length > 0 && (
        <Section tone="modified" icon="~" title="Lines edited" count={lines.modified.length}>
          <div className="chg-hint">Changed values are highlighted: old value struck through, new value in green.</div>
          <JvLinesTable rows={lines.modified} mode="modified" />
        </Section>
      )}
      {lines?.added?.length > 0 && (
        <Section tone="added" icon="+" title="Lines added" count={lines.added.length}>
          <JvLinesTable rows={lines.added} mode="added" />
        </Section>
      )}
      {lines?.removed?.length > 0 && (
        <Section tone="removed" icon="−" title="Lines removed" count={lines.removed.length}>
          <JvLinesTable rows={lines.removed} mode="removed" />
        </Section>
      )}

      {items?.modified?.length > 0 && (
        <Section tone="modified" icon="~" title="Items edited" count={items.modified.length}>
          <ModifiedItemsTable rows={items.modified} />
        </Section>
      )}
      {items?.added?.length > 0 && (
        <Section tone="added" icon="+" title="Items added" count={items.added.length}>
          <ItemsTable rows={items.added} />
        </Section>
      )}
      {items?.removed?.length > 0 && (
        <Section tone="removed" icon="−" title="Items removed" count={items.removed.length}>
          <ItemsTable rows={items.removed} />
        </Section>
      )}
    </div>
  );
}
