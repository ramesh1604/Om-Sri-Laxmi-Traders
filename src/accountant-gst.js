const paise = n => Math.round((Number(n) || 0) * 100);
const dateOf = tx => String(tx.invoice_date || tx.created_at || '').slice(0, 10);

// Use invoice totals in the selected period. Input tax allocated to sold
// inventory is useful for costing, but is not the period's purchase IGST.
export function accountantGstReport(transactions, monthId, items = []) {
  const sales = [], purchases = [];
  const lineTax = new Map();
  for (const item of items) {
    lineTax.set(item.transaction_id, (lineTax.get(item.transaction_id) || 0) + paise(item.gst_amount));
  }
  const discrepancies = [];
  let cgst = 0, sgst = 0, igst = 0, unclassified = 0, inputIgst = 0, otherInput = 0;
  for (const tx of transactions) {
    const date = dateOf(tx);
    if (!date.startsWith(monthId) || !['sale', 'purchase'].includes(tx.type)) continue;
    const tax = paise(tx.tax), label = String(tx.gst_label || '').toUpperCase().replace(/[^A-Z]/g, '');
    if (tx.type === 'purchase') {
      const isIgst = label.includes('IGST');
      purchases.push({ tx, date, tax, isIgst });
      if (isIgst) inputIgst += tax; else otherInput += tax;
      continue;
    }
    if (lineTax.has(tx.id) && Math.abs(lineTax.get(tx.id) - tax) > 1) {
      discrepancies.push({ tx, invoiceTax: tax, lineTax: lineTax.get(tx.id) });
    }
    let central = 0, state = 0, integrated = 0, unknown = 0;
    if (label.includes('IGST')) integrated = tax;
    else if (label.includes('CGST') || label.includes('SGST') ||
      label === 'GSTINCLUDED' || tx.customer_name === 'Walkmate Retail' || tx.sale_type === 'wholesale') {
      central = Math.round(tax / 2);
      state = tax - central;
    } else unknown = tax;
    cgst += central; sgst += state; igst += integrated; unclassified += unknown;
    sales.push({ tx, date, cgst: central, sgst: state, igst: integrated, unclassified: unknown });
  }
  sales.sort((a, b) => b.date.localeCompare(a.date));
  purchases.sort((a, b) => b.date.localeCompare(a.date));
  return { sales, purchases, discrepancies, cgst, sgst, igst, unclassified, inputIgst, otherInput,
    output: cgst + sgst + igst + unclassified, netEstimate: cgst + sgst + igst + unclassified - inputIgst };
}
