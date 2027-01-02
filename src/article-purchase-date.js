const normalize = value => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const articleKey = (number, colour, size) => number && colour && size ? normalize(number + colour + size) : '';
const keyFromName = name => {
  const match = String(name || '').match(/\b([a-z]{1,5}\s*[- ]?\s*\d{3,}[a-z0-9]*)[\s-]+([a-z]+)[\s-]+(\d{1,2}\s*x\s*\d{1,2})\b/i);
  return match ? articleKey(match[1], match[2], match[3]) : '';
};

// Purchase invoice dates can predate their entry into the app. Match by
// inventory ID first, then by the complete article name or an unambiguous SKU.
export function createPurchaseDateLookup(transactions, items, products) {
  const transactionsById = new Map(transactions.map(t => [t.id, t]));
  const inventory = new Map(products.map(p => [p.id, p]));
  const byId = new Map(), byName = new Map(), bySku = new Map();
  const add = (map, key, value) => {
    if (!key) return;
    const list = map.get(key) || [];
    list.push(value);
    map.set(key, list);
  };
  for (const item of items) {
    const tx = transactionsById.get(item.transaction_id);
    if (tx?.type !== 'purchase') continue;
    const date = tx.invoice_date || String(tx.created_at || '').slice(0, 10);
    if (!date) continue;
    const ref = item.inventory_ref || item.product_id;
    const product = inventory.get(ref);
    const name = normalize(item.product_name || product?.name);
    const entry = { date, name };
    add(byId, ref, entry);
    add(byName, name, entry);
    const sku = articleKey(item.inventory_article_number || product?.article_number,
      item.inventory_colour || product?.colour, item.inventory_size || product?.size) || keyFromName(item.product_name);
    add(bySku, sku, entry);
  }
  return (item, sale) => {
    if (item.source_purchase_date) return item.source_purchase_date;
    const ref = item.inventory_ref || item.product_id;
    const product = inventory.get(ref);
    const name = normalize(item.product_name || product?.name);
    const sku = articleKey(item.inventory_article_number || product?.article_number,
      item.inventory_colour || product?.colour, item.inventory_size || product?.size) || keyFromName(item.product_name);
    let candidates = byId.get(ref) || byName.get(name) || byName.get(normalize(product?.name)) || [];
    if (!candidates.length && sku) {
      const matches = bySku.get(sku) || [];
      if (new Set(matches.map(p => p.name)).size === 1) candidates = matches;
    }
    if (candidates.length) {
      const saleDate = sale?.invoice_date || String(sale?.created_at || '').slice(0, 10);
      const earlier = candidates.filter(p => p.date <= saleDate);
      return (earlier.length ? earlier : candidates).reduce((latest, p) => p.date > latest ? p.date : latest, '');
    }
    return product?.last_purchase_date || null;
  };
}

export function formatArticlePurchaseDate(date) {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return 'Unavailable';
  const [year, month, day] = date.split('-');
  const months = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
  return months[Number(month) - 1] ? `${day}-${months[Number(month) - 1]}-${year}` : 'Unavailable';
}
