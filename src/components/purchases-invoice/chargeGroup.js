// Shared charges (مصروف) group — page side of backend Purchase-invoice/charge-group.ts.
//
// The owner invoice holds the group's charges (full amounts; posted once in
// its JV). For item COST, its add-to-cost and shipping charges are split
// across the owner and the invoices sharing them, by each one's items total
// (Value charges) / offer total (OFR charges) — or by each one's weight in
// tons, when the owner chose that (group.splitBy === "weight"). The cost formulas then run as
// usual on each invoice's share.

const share = (part, whole) => (whole > 0 ? part / whole : 0);

// Charge totals from this invoice's own مصروف rows (same sums as the page).
export function rowTotals(rows) {
  const t = { shipN: 0, chargesN: 0, shipO: 0, chargesO: 0 };
  for (const r of rows || []) {
    if (r.shipping) {
      t.shipN += Number(r.value) || 0;
      t.shipO += Number(r.valueOFR) || 0;
    }
    if (r.addToItemCost) {
      t.chargesN += Number(r.value) || 0;
      t.chargesO += Number(r.valueOFR) || 0;
    }
  }
  return t;
}

// This invoice's percentage of the group, using its live (possibly unsaved)
// totals and the other invoices' saved totals.
export function groupPercent(group, invoiceId, liveItemsTotal, liveOfferTotal) {
  const others = (group?.participants || []).filter((p) => p.id !== invoiceId);
  if (group?.splitBy === "weight") {
    const w = (p) => Number(p?.weight) || 0;
    const mine = w((group.participants || []).find((p) => p.id === invoiceId));
    const p = share(mine, mine + others.reduce((s, x) => s + w(x), 0));
    return { pN: p, pO: p, hasOthers: others.length > 0 };
  }
  const oN = others.reduce((s, p) => s + (Number(p.itemsTotal) || 0), 0);
  const oO = others.reduce((s, p) => s + (Number(p.offerTotal) || 0), 0);
  return {
    pN: share(liveItemsTotal, liveItemsTotal + oN),
    pO: share(liveOfferTotal, liveOfferTotal + oO),
    hasOthers: others.length > 0,
  };
}

// The charge totals the cost formulas should use for this invoice.
//   owner:  its shared rows are the group's → its share of them, plus its
//           "this invoice only" rows (ownerOnly) in full
//   member: its own rows + its share of the owner's
export function effectiveChargeTotals(own, group, invoiceId, liveItemsTotal, liveOfferTotal, ownerOnly = null) {
  if (!group?.role) return own;
  const { pN, pO, hasOthers } = groupPercent(group, invoiceId, liveItemsTotal, liveOfferTotal);
  if (!hasOthers) return own;
  const isOwner = group.role === "owner";
  const only = ownerOnly || { shipN: 0, chargesN: 0, shipO: 0, chargesO: 0 };
  const g = isOwner
    ? {
        shipN: own.shipN - only.shipN,
        chargesN: own.chargesN - only.chargesN,
        shipO: own.shipO - only.shipO,
        chargesO: own.chargesO - only.chargesO,
      }
    : group.groupTotals || own;
  const base = isOwner ? only : own;
  return {
    shipN: base.shipN + g.shipN * pN,
    chargesN: base.chargesN + g.chargesN * pN,
    shipO: base.shipO + g.shipO * pO,
    chargesO: base.chargesO + g.chargesO * pO,
  };
}

// Charge % of one مصروف row, on the same base its cost formula divides by:
//   Shipping rows → ÷ invoice items total            (as in the CFR)
//   other rows    → ÷ (invoice items total + shipping) (as in the final cost)
// `base` comes from the purchase page: { total, ship, share, useOfr } — G
// invoices use the OFR figures; `share` is this invoice's part of a shared
// row (1 if not shared).
export function rowChargePercent(row, base) {
  if (!base) return 0;
  const amount = Number(base.useOfr ? row?.valueOFR : row?.value) || 0;
  const denom = (Number(base.total) || 0) + (row?.shipping ? 0 : Number(base.ship) || 0);
  // a "this invoice only" row is never split → full amount
  const share = row?.notShared ? 1 : Number(base.share) || 0;
  return denom > 0 ? (amount * share / denom) * 100 : 0;
}
