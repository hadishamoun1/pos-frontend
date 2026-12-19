// Shared charges (مصروف) group panel, shown at the top of the مصروف window.
//
//   • On a member invoice: a locked notice pointing to the invoice the
//     charges were entered in, plus this invoice's share of each charge.
//   • Otherwise: pick the invoices that share this invoice's charges, with a
//     live preview of how the add-to-cost and shipping charges split.
//
// The split is for item COST only (by items total or by weight); accounting posts the
// charges once, in full, in this invoice's JV. See chargeGroup.js.
import React, { useEffect, useMemo, useState } from "react";
import { axiosClient } from "../api/axiosClient";
import { hasPerm } from "../auth/authz";
import { groupPercent, rowTotals } from "./chargeGroup";
import "./styles/chargeGroupPanel.css";

const fmt = (n) =>
  Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtTons = (n) => Number(n || 0).toLocaleString("en-US", { maximumFractionDigits: 4 });
const pctText = (p) => `${(Number(p || 0) * 100).toFixed(1)}%`;

export default function ChargeGroupPanel({
  invoiceId,
  chargeGroup,
  onChargeGroupChange,
  onOpenInvoice,
  rows,
  liveItemsTotal = 0,
  liveOfferTotal = 0,
}) {
  if (!invoiceId) return null;
  if (chargeGroup?.role === "member") {
    return (
      <MemberNotice
        group={chargeGroup}
        invoiceId={invoiceId}
        onOpenInvoice={onOpenInvoice}
        liveItemsTotal={liveItemsTotal}
        liveOfferTotal={liveOfferTotal}
      />
    );
  }
  return (
    <OwnerEditor
      invoiceId={invoiceId}
      group={chargeGroup}
      onChange={onChargeGroupChange}
      rows={rows}
      liveItemsTotal={liveItemsTotal}
      liveOfferTotal={liveOfferTotal}
    />
  );
}

// ── Member: locked, read-only share ────────────────────────────────────
function MemberNotice({ group, invoiceId, onOpenInvoice, liveItemsTotal, liveOfferTotal }) {
  const owner = group.owner || {};
  const { pN, pO } = groupPercent(group, invoiceId, liveItemsTotal, liveOfferTotal);
  const byWeight = group.splitBy === "weight";
  const myWeight = (group.participants || []).find((p) => p.id === invoiceId)?.weight;
  const costRows = (group.groupRows || []).filter((r) => r.addToItemCost || r.shipping);
  const tot = costRows.reduce(
    (t, r) => ({ v: t.v + r.value * pN, o: t.o + r.valueOFR * pO }),
    { v: 0, o: 0 }
  );

  return (
    <div className="cgp cgp-member">
      <div className="cgp-lock">
        <span className="cgp-lock-icon" aria-hidden="true">🔒</span>
        <div className="cgp-lock-text">
          <strong>These charges are shared from invoice {owner.number}.</strong>
          <span>To view or edit them, open invoice {owner.number}.</span>
        </div>
        <button type="button" className="cgp-btn cgp-btn-primary" onClick={() => onOpenInvoice?.(owner.id)}>
          Open {owner.number}
        </button>
      </div>

      <div className="cgp-sub">
        This invoice's share: <strong>{pctText(pN)}</strong> of the shipment ({byWeight ? `by weight: ${fmtTons(myWeight)} tons` : "by invoice amount"})
        {Math.abs(pO - pN) > 0.0005 && <> · OFR {pctText(pO)}</>}. Used for item cost only — the charges are
        posted in full in {owner.number}'s journal voucher.
      </div>

      {costRows.length > 0 ? (
        <table className="cgp-table">
          <thead>
            <tr>
              <th>Charge</th>
              <th className="num">Full amount</th>
              <th className="num">This invoice's share</th>
              <th className="num">Share OFR</th>
            </tr>
          </thead>
          <tbody>
            {costRows.map((r, i) => (
              <tr key={i}>
                <td>
                  {r.chargeName || "—"}
                  {r.shipping && <span className="cgp-tag">Shipping</span>}
                  {r.addToItemCost && <span className="cgp-tag">Add to cost</span>}
                </td>
                <td className="num">{fmt(r.value)} {r.currency || ""}</td>
                <td className="num cgp-strong">{fmt(r.value * pN)}</td>
                <td className="num">{fmt(r.valueOFR * pO)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td>Total</td>
              <td />
              <td className="num">{fmt(tot.v)}</td>
              <td className="num">{fmt(tot.o)}</td>
            </tr>
          </tfoot>
        </table>
      ) : (
        <div className="cgp-empty">{owner.number} has no add-to-cost or shipping charges yet.</div>
      )}

      <div className="cgp-foot">Charges in the table below are this invoice's own and are not shared.</div>
    </div>
  );
}

// ── Owner (or not in a group yet): choose who shares these charges ─────
function OwnerEditor({ invoiceId, group, onChange, rows, liveItemsTotal, liveOfferTotal }) {
  const canManage = hasPerm("purchases.update");
  const savedMembers = useMemo(
    () => (group?.participants || []).filter((p) => !p.isOwner),
    [group]
  );
  const [draft, setDraft] = useState(savedMembers);
  // How to split: "amount" (items total) or "weight" (tons typed per invoice)
  const savedSplitBy = group?.splitBy === "weight" ? "weight" : "amount";
  const savedWeights = useMemo(
    () => Object.fromEntries((group?.participants || []).map((p) => [p.id, p.weight == null ? "" : String(p.weight)])),
    [group]
  );
  const [splitBy, setSplitBy] = useState(savedSplitBy);
  const [weights, setWeights] = useState(savedWeights);
  const [open, setOpen] = useState(savedMembers.length > 0);
  const [q, setQ] = useState("");
  const [candidates, setCandidates] = useState([]);
  const [searching, setSearching] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    setDraft(savedMembers);
    setSplitBy(savedSplitBy);
    setWeights(savedWeights);
    if (savedMembers.length) setOpen(true);
  }, [savedMembers, savedSplitBy, savedWeights]);

  // Search (debounced) while the picker is open.
  useEffect(() => {
    if (!open || !canManage) return;
    let alive = true;
    setSearching(true);
    const t = setTimeout(() => {
      axiosClient
        .get(`/purchase-invoices/${invoiceId}/charge-group/candidates`, { params: { q } })
        .then((r) => alive && setCandidates(r.data || []))
        .catch(() => alive && setCandidates([]))
        .finally(() => alive && setSearching(false));
    }, 250);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [open, q, invoiceId, canManage]);

  const draftIds = new Set(draft.map((d) => d.id));
  const byWeight = splitBy === "weight";
  const weightOf = (id) => Number(weights[id]) || 0;

  // Live preview: this invoice's unsaved items + its current (unsaved) rows.
  // (rows under "Charges for this invoice only" are not split)
  const t = rowTotals((rows || []).filter((r) => !r.notShared));
  const parts = [
    { id: invoiceId, number: "This invoice", itemsTotal: liveItemsTotal, offerTotal: liveOfferTotal, self: true },
    ...draft,
  ];
  const baseN = (p) => (byWeight ? weightOf(p.id) : Number(p.itemsTotal || 0));
  const baseO = (p) => (byWeight ? weightOf(p.id) : Number(p.offerTotal || 0));
  const gN = parts.reduce((s, p) => s + baseN(p), 0);
  const gO = parts.reduce((s, p) => s + baseO(p), 0);
  const weightMissing = draft.length > 0 && byWeight && parts.some((p) => !(weightOf(p.id) > 0));
  const dirty =
    draft.length !== savedMembers.length ||
    draft.some((d) => !savedMembers.some((s) => s.id === d.id)) ||
    (draft.length > 0 &&
      (splitBy !== savedSplitBy ||
        (byWeight && parts.some((p) => weightOf(p.id) !== (Number(savedWeights[p.id]) || 0)))));

  const save = async () => {
    setSaving(true);
    setErr("");
    try {
      const { data } = await axiosClient.put(`/purchase-invoices/${invoiceId}/charge-group`, {
        memberIds: draft.map((d) => d.id),
        splitBy,
        ...(byWeight && { weights: parts.map((p) => ({ id: p.id, weight: weightOf(p.id) || null })) }),
      });
      onChange?.(data?.role ? data : null);
    } catch (e) {
      setErr(e?.response?.data?.message || e?.message || "Could not save");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={`cgp cgp-owner ${open ? "open" : ""}`}>
      <button type="button" className="cgp-head" onClick={() => setOpen((v) => !v)}>
        <span className="cgp-head-title">
          Shared with other invoices
          {savedMembers.length > 0 && <span className="cgp-count">{savedMembers.length}</span>}
        </span>
        <span className="cgp-head-hint">
          {savedMembers.length
            ? `Add-to-cost and shipping charges are split with ${savedMembers.map((m) => m.number).join(", ")}`
            : "Split these charges' cost across invoices of the same shipment"}
        </span>
        <span className="cgp-caret">{open ? "▲" : "▼"}</span>
      </button>

      {open && (
        <div className="cgp-body">
          <div className="cgp-sub">
            The <strong>Add to cost</strong> and <strong>Shipping</strong> charges below are split across these invoices by
            {byWeight ? "each one's weight in tons" : "each one's invoice amount (items total)"}, for item cost only. The journal voucher still posts every charge once, in full, in this
            invoice — together with the other invoices' purchase amounts.
          </div>

          {canManage && (
            <div className="cgp-picker">
              <input
                type="text"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search invoice / order number or supplier…"
              />
              <div className="cgp-candidates">
                {searching && <div className="cgp-empty">Searching…</div>}
                {!searching && candidates.length === 0 && <div className="cgp-empty">No invoices found.</div>}
                {!searching &&
                  candidates.map((c) => {
                    const added = draftIds.has(c.id);
                    return (
                      <div key={c.id} className="cgp-cand">
                        <span className="cgp-cand-no">{c.number}</span>
                        <span className="cgp-cand-sup">{c.supplierName || "—"}</span>
                        <span className="cgp-cand-st">{c.status}</span>
                        <span className="cgp-cand-amt">{fmt(c.itemsTotal)}</span>
                        <button
                          type="button"
                          className="cgp-btn"
                          disabled={added || !!c.blockedReason}
                          title={c.blockedReason || undefined}
                          onClick={() => setDraft((d) => [...d, c])}
                        >
                          {added ? "Added" : c.blockedReason ? "Unavailable" : "+ Add"}
                        </button>
                      </div>
                    );
                  })}
              </div>
            </div>
          )}

          {draft.length > 0 && (
            <div className="cgp-split" role="group" aria-label="Split charges by">
              <span className="cgp-split-label">Split by</span>
              {[
                ["amount", "Invoice amount"],
                ["weight", "Weight (tons)"],
              ].map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className={`cgp-split-opt ${splitBy === value ? "active" : ""}`}
                  aria-pressed={splitBy === value}
                  disabled={!canManage}
                  onClick={() => setSplitBy(value)}
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          {draft.length > 0 ? (
            <table className="cgp-table">
              <thead>
                <tr>
                  <th>Invoice</th>
                  <th className="num">Items total</th>
                  {byWeight && <th className="num">Weight (tons)</th>}
                  <th className="num">%</th>
                  <th className="num">Shipping share</th>
                  <th className="num">Add-to-cost share</th>
                  {canManage && <th />}
                </tr>
              </thead>
              <tbody>
                {parts.map((p) => {
                  const pN = gN > 0 ? baseN(p) / gN : 0;
                  const pO = gO > 0 ? baseO(p) / gO : 0;
                  return (
                    <tr key={p.id} className={p.self ? "cgp-self" : ""}>
                      <td>
                        <strong>{p.number}</strong>
                        {!p.self && p.supplierName && <span className="cgp-muted"> · {p.supplierName}</span>}
                        {!p.self && p.status && p.status !== "Recieved" && (
                          <span className="cgp-tag cgp-tag-warn" title="Its cost is applied once it is received">
                            {p.status}
                          </span>
                        )}
                      </td>
                      <td className="num">{fmt(p.itemsTotal)}</td>
                      {byWeight && (
                        <td className="num">
                          <input
                            type="number"
                            min="0"
                            step="any"
                            className={`cgp-weight ${weightOf(p.id) > 0 ? "" : "missing"}`}
                            aria-label={`Weight in tons, ${p.number}`}
                            placeholder="Tons"
                            disabled={!canManage}
                            value={weights[p.id] ?? ""}
                            onChange={(e) => setWeights((w) => ({ ...w, [p.id]: e.target.value }))}
                            onWheel={(e) => e.currentTarget.blur()}
                          />
                        </td>
                      )}
                      <td className="num">{weightMissing ? "—" : pctText(pN)}</td>
                      <td className="num" title={`OFR ${fmt(t.shipO * pO)}`}>{weightMissing ? "—" : fmt(t.shipN * pN)}</td>
                      <td className="num cgp-strong" title={`OFR ${fmt(t.chargesO * pO)}`}>{weightMissing ? "—" : fmt(t.chargesN * pN)}</td>
                      {canManage && (
                        <td className="num">
                          {!p.self && (
                            <button
                              type="button"
                              className="cgp-x"
                              title="Remove from the group"
                              onClick={() => setDraft((d) => d.filter((x) => x.id !== p.id))}
                            >
                              ✕
                            </button>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <td>Total</td>
                  <td className="num">{fmt(parts.reduce((s, p) => s + Number(p.itemsTotal || 0), 0))}</td>
                  {byWeight && <td className="num">{fmtTons(gN)}</td>}
                  <td className="num">100%</td>
                  <td className="num">{fmt(t.shipN)}</td>
                  <td className="num">{fmt(t.chargesN)}</td>
                  {canManage && <td />}
                </tr>
              </tfoot>
            </table>
          ) : (
            <div className="cgp-empty">Not shared — all charges count fully on this invoice.</div>
          )}

          {err && <div className="cgp-err">{err}</div>}

          {canManage && (
            <div className="cgp-actions">
              <span className="cgp-muted">
                {weightMissing
                  ? "Enter the weight in tons of every invoice to save."
                  : "The split uses this invoice's saved charges — after changing charges, save the invoice too."}
              </span>
              <button type="button" className="cgp-btn cgp-btn-primary" disabled={!dirty || saving || weightMissing} onClick={save}>
                {saving ? "Saving…" : "Save sharing"}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
