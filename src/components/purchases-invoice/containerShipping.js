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
// without one the columns are locked and everything is 0. Quotations are
// automatic — the shipping split equally per container — unless typed in
// (shippingQuotation not null = typed). Typed ones keep their value and the
// rest of the shipping is split equally over the other containers, so the
// charges always add up to the مصروف shipping. CFR then uses each row's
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
//   quotation / auto — the per-container quotation used, and whether it's
//                      the automatic equal share
// `totalShipping` null/undefined = locked (no shipping row in مصروف).
export function computeContainerShipping(items, totalShipping = null) {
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

  // Automatic quotation: what's left of the shipping after the typed
  // quotations, split equally over the remaining containers.
  let autoQuote = 0;
  if (!locked) {
    let typed = 0;
    let autoContainers = 0;
    (items || []).forEach((it, i) => {
      if (leadOf(it, i) !== i) return; // count each container once
      const containers = num(it.numberOfContainers) || 1;
      if (isManualQuote(it.shippingQuotation)) typed += num(it.shippingQuotation) * containers;
      else autoContainers += containers;
    });
    autoQuote = autoContainers > 0 ? Math.max(0, num(totalShipping) - typed) / autoContainers : 0;
  }

  return (items || []).map((it, i) => {
    const k = it?.containerGroup;
    const g = k ? groups.get(k) : null;
    const merged = !!(g && g.rows.length > 1);
    const first = merged ? items[g.rows[0]] : it;
    const auto = !isManualQuote(first.shippingQuotation);
    const quotation = locked ? 0 : auto ? autoQuote : num(first.shippingQuotation);
    const containers = num(first.numberOfContainers) || 1;
    const pct = merged ? (g.qty > 0 ? num(it.quantity) / g.qty : 0) : 1;
    return {
      pct,
      quotation,
      auto,
      locked,
      charge: Math.round(pct * quotation * containers * 100) / 100,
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
