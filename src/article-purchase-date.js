// The app records the latest purchase for an article, not a physical lot allocation.
export function createPurchaseDateLookup(transactions, items, products) {
  const transactionsById = new Map(transactions.map(t => [t.id, t]));
  const purchasesByArticle = new Map();
  const inventory = new Map(products.map(p => [p.id, p]));
  for (const item of items) {
    const tx = transactionsById.get(item.transaction_id);
    const ref = item.inventory_ref || item.product_id;
    if (!ref || tx?.type !== 'purchase') continue;
    const date = tx.invoice_date || String(tx.created_at || '').slice(0, 10);
    if (!date) continue;
    const list = purchasesByArticle.get(ref) || [];
    list.push({ date, createdAt: tx.created_at });
    purchasesByArticle.set(ref, list);
  }
  return (item, sale) => {
    if (item.source_purchase_date) return item.source_purchase_date;
    const ref = item.inventory_ref || item.product_id;
    if (!ref || !sale) return null;
    const saleDate = sale.invoice_date || String(sale.created_at || '').slice(0, 10);
    const candidates = (purchasesByArticle.get(ref) || []).filter(p =>
      p.date <= saleDate && (!p.createdAt || !sale.created_at || p.createdAt <= sale.created_at));
    if (candidates.length) return candidates.reduce((latest, p) => p.date > latest ? p.date : latest, '');
    const product = inventory.get(ref);
    if (product?.last_purchase_date && product.last_purchase_date <= saleDate &&
        (!product.created_at || !sale.created_at || product.created_at <= sale.created_at)) {
      return product.last_purchase_date;
    }
    return null;
  };
}

export function formatArticlePurchaseDate(date) {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return 'Unavailable';
  const [year, month, day] = date.split('-');
  const months = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
  return months[Number(month) - 1] ? `${day}-${months[Number(month) - 1]}-${year}` : 'Unavailable';
}
