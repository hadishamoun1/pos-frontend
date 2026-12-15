// Shared charges (مصروف) group — page side of backend Purchase-invoice/charge-group.ts.
//
// The owner invoice holds the group's charges (full amounts; posted once in
// its JV). For item COST, its add-to-cost and shipping charges are split
// across the owner and the invoices sharing them, by each one's items total
// (Value charges) / offer total (OFR charges). The cost formulas then run as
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
  const oN = others.reduce((s, p) => s + (Number(p.itemsTotal) || 0), 0);
  const oO = others.reduce((s, p) => s + (Number(p.offerTotal) || 0), 0);
  return {
    pN: share(liveItemsTotal, liveItemsTotal + oN),
    pO: share(liveOfferTotal, liveOfferTotal + oO),
    hasOthers: others.length > 0,
  };
}

// The charge totals the cost formulas should use for this invoice.
//   owner:  its rows are the group's → its share of them
//   member: its own rows + its share of the owner's
export function effectiveChargeTotals(own, group, invoiceId, liveItemsTotal, liveOfferTotal) {
  if (!group?.role) return own;
  const { pN, pO, hasOthers } = groupPercent(group, invoiceId, liveItemsTotal, liveOfferTotal);
  if (!hasOthers) return own;
  const isOwner = group.role === "owner";
  const g = isOwner ? own : group.groupTotals || own;
  const base = isOwner ? { shipN: 0, chargesN: 0, shipO: 0, chargesO: 0 } : own;
  return {
    shipN: base.shipN + g.shipN * pN,
    chargesN: base.chargesN + g.chargesN * pN,
    shipO: base.shipO + g.shipO * pO,
    chargesO: base.chargesO + g.chargesO * pO,
  };
}
