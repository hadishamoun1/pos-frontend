// Per-row container shipping on the purchase items table.
//
// Rows can share one container ("merged"): they carry the same containerGroup
// key. A merged container's type, Nb of Cont and Shipping Quotation are
// shared (kept equal on all its rows). Each row's share of the container is
// its quantity ÷ the container's total quantity, and
//   Shipping Charge = container % × Shipping Quotation × Nb of Cont
// A row on its own is 100% of its containers.
//
// The shipping comes from the مصروف rows ticked Shipping (`totalShipping`);
// without one the columns are locked and everything is 0. A container with a
// typed quotation (shippingQuotation not null) keeps
//   charge = container % × quotation × Nb of Cont.
// The shipping left after the typed ones goes to the rows WITHOUT a typed
// quotation by value: charge = left × row total ÷ total of those rows (Total
// OFR on G — useOfr). With nothing typed that is row total ÷ invoice items
// total × shipping. The charges always add up to the مصروف shipping. CFR then uses each row's
// Ship % (purchases-invoice.jsx / backend charge-group.ts).

export const CONTAINER_TYPES = [
  "20' Normal",
  "40' Normal",
  "20' Open Top",
  "40' Open Top",
  "20' High Cube",
  "40' High Cube",
  "40' High Cube Open Top",
];

// Fields shared by every row of a merged container.
export const SHARED_CONTAINER_FIELDS = ["containerType", "shippingQuotation", "numberOfContainers"];

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

export const newContainerGroupKey = () => `cg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

// A typed quotation (null / "" = automatic).
export const isManualQuote = (v) => v !== null && v !== undefined && v !== "";

// For each row: { pct, charge, quotation, auto, groupKey, label, isFirst, size }
//   label  — merged container number (1, 2, …) in table order; null if alone
//   isFirst — first row of its merged container (where the shared inputs sit)
//   quotation / auto — the per-container quotation used (for an automatic
//                      row: its container's charge ÷ Nb of Cont), and whether
//                      it's automatic (split by value)
// `totalShipping` null/undefined = locked (no shipping row in مصروف).
// `useOfr` — G invoices: rows' value is their Total OFR.
export function computeContainerShipping(items, totalShipping = null, useOfr = false) {
  const groups = new Map(); // key -> { rows: [index], qty }
  (items || []).forEach((it, i) => {
    const k = it?.containerGroup;
    if (!k) return;
    if (!groups.has(k)) groups.set(k, { rows: [], qty: 0 });
    const g = groups.get(k);
    g.rows.push(i);
    g.qty += num(it.quantity);
  });

  // Only keys with 2+ rows are real merges.
  let n = 0;
  const labels = new Map();
  (items || []).forEach((it) => {
    const k = it?.containerGroup;
    if (k && groups.get(k)?.rows.length > 1 && !labels.has(k)) labels.set(k, ++n);
  });

  const locked = totalShipping === null || totalShipping === undefined;
  const leadOf = (it, i) => {
    const k = it?.containerGroup;
    const g = k ? groups.get(k) : null;
    return g && g.rows.length > 1 ? g.rows[0] : i;
  };

  // Rows without a typed quotation share what's left after the typed ones,
  // by their value.
  const isAutoRow = (it, i) => !isManualQuote((items[leadOf(it, i)] || it).shippingQuotation);
  // page rows keep their total in `total`; saved rows (server) in `totalAmount`
  const rowValue = (it) => num(useOfr ? it?.totalOFR : it?.total ?? it?.totalAmount);
  let left = 0;
  let autoValue = 0;
  let autoRows = 0;
  if (!locked) {
    let typed = 0;
    (items || []).forEach((it, i) => {
      if (isAutoRow(it, i)) {
        autoValue += rowValue(it);
        autoRows += 1;
      } else if (leadOf(it, i) === i) {
        typed += num(it.shippingQuotation) * (num(it.numberOfContainers) || 1); // each container once
      }
    });
    left = Math.max(0, num(totalShipping) - typed);
  }
  // no values yet → split equally by row
  const autoCharge = (it) =>
    autoValue > 0 ? (left * rowValue(it)) / autoValue : autoRows > 0 ? left / autoRows : 0;
  const autoContainerCharge = new Map(); // lead index -> container's charge
  (items || []).forEach((it, i) => {
    if (locked || !isAutoRow(it, i)) return;
    const lead = leadOf(it, i);
    autoContainerCharge.set(lead, (autoContainerCharge.get(lead) || 0) + autoCharge(it));
  });

  return (items || []).map((it, i) => {
    const k = it?.containerGroup;
    const g = k ? groups.get(k) : null;
    const merged = !!(g && g.rows.length > 1);
    const first = merged ? items[g.rows[0]] : it;
    const auto = !isManualQuote(first.shippingQuotation);
    const containers = num(first.numberOfContainers) || 1;
    const pct = merged ? (g.qty > 0 ? num(it.quantity) / g.qty : 0) : 1;
    const quotation = locked
      ? 0
      : auto
      ? (autoContainerCharge.get(merged ? g.rows[0] : i) || 0) / containers
      : num(first.shippingQuotation);
    const charge = locked ? 0 : auto ? autoCharge(it) : pct * quotation * containers;
    return {
      pct,
      quotation,
      auto,
      locked,
      charge: Math.round(charge * 100) / 100,
      groupKey: merged ? k : null,
      label: merged ? labels.get(k) : null,
      isFirst: !merged || g.rows[0] === i,
      size: merged ? g.rows.length : 1,
    };
  });
}

// Puts `targetIndex` into the same container as `sourceIndex` and moves it
// right under that container's last row. Takes the container's shared fields.
export function mergeRows(items, sourceIndex, targetIndex) {
  if (sourceIndex === targetIndex) return items;
  const list = [...items];
  const src = { ...list[sourceIndex] };
  const key = src.containerGroup || newContainerGroupKey();
  src.containerGroup = key;
  list[sourceIndex] = src;

  // the container's other rows take the same key/shared values
  const target = { ...list[targetIndex], containerGroup: key };
  for (const f of SHARED_CONTAINER_FIELDS) target[f] = src[f];
  if (!num(target.numberOfContainers)) target.numberOfContainers = num(src.numberOfContainers) || 1;
  if (!num(src.numberOfContainers)) {
    src.numberOfContainers = 1;
    target.numberOfContainers = 1;
  }

  // leaving its old container: if that container is left with one row, clear it
  const oldKey = list[targetIndex].containerGroup;
  list.splice(targetIndex, 1);
  if (oldKey && oldKey !== key) {
    const rest = list.filter((r) => r.containerGroup === oldKey);
    if (rest.length === 1) {
      const idx = list.indexOf(rest[0]);
      list[idx] = { ...rest[0], containerGroup: null };
    }
  }

  // insert after the last row of the container
  let last = -1;
  list.forEach((r, i) => {
    if (r.containerGroup === key) last = i;
  });
  list.splice(last + 1, 0, target);
  // keep the shared values equal on every row of the container
  return list.map((r) => (r.containerGroup === key ? { ...r, ...pick(src, SHARED_CONTAINER_FIELDS) } : r));
}

export function unmergeRow(items, index) {
  const key = items[index]?.containerGroup;
  if (!key) return items;
  const list = items.map((r, i) => (i === index ? { ...r, containerGroup: null } : r));
  const rest = list.filter((r) => r.containerGroup === key);
  if (rest.length === 1) {
    const idx = list.indexOf(rest[0]);
    list[idx] = { ...rest[0], containerGroup: null };
  }
  return list;
}

// Editing a shared field on one row of a merged container updates all of it.
export function setSharedField(items, index, field, value) {
  const key = items[index]?.containerGroup;
  const merged = key && items.filter((r) => r.containerGroup === key).length > 1;
  return items.map((r, i) =>
    i === index || (merged && r.containerGroup === key) ? { ...r, [field]: value } : r
  );
}

function pick(o, fields) {
  const out = {};
  for (const f of fields) out[f] = o[f];
  return out;
}
