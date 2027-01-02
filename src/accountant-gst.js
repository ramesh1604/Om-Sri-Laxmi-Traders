const paise = n => Math.round((Number(n) || 0) * 100);
const dateOf = tx => String(tx.invoice_date || tx.created_at || '').slice(0, 10);

// Use invoice totals in the selected period. Input tax allocated to sold
// inventory is useful for costing, but is not the period's purchase IGST.
export function accountantGstReport(transactions, monthId, items = []) {
  const sales = [], purchases = [];
  const lineTax = new Map();
  const costs = new Map();
  const allocatedInputs = new Map();
  for (const item of items) {
    lineTax.set(item.transaction_id, (lineTax.get(item.transaction_id) || 0) + paise(item.gst_amount));
    const qty = Math.max(0, Number(item.quantity || 0) - Number(item.returned_quantity || 0));
    const cost = costs.get(item.transaction_id) || { amount: 0, missing: false };
    if (qty && !(Number(item.cost_price) > 0)) cost.missing = true;
    cost.amount += paise(Number(item.cost_price || 0) * qty);
    costs.set(item.transaction_id, cost);
    const input = allocatedInputs.get(item.transaction_id) || { amount: 0, missing: false };
    const saved = Number(item.input_gst_amount || 0);
    const perUnit = Number(item.inventory_gst_amount || 0);
    if (saved > 0) input.amount += paise(saved);
    else if (perUnit > 0) input.amount += paise(perUnit * qty);
    else if (qty > 0) input.missing = true;
    allocatedInputs.set(item.transaction_id, input);
  }
  const discrepancies = [];
  let cgst = 0, sgst = 0, igst = 0, unclassified = 0, inputIgst = 0, otherInput = 0;
  for (const tx of transactions) {
    const date = dateOf(tx);
    if (!date.startsWith(monthId) || !['sale', 'purchase'].includes(tx.type)) continue;
    if (tx.type === 'sale' && tx.sale_type !== 'wholesale' &&
        !(tx.sale_type === 'retail' && tx.customer_name === 'Walkmate Retail')) continue;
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
    const cost = costs.get(tx.id) || { amount: 0, missing: true };
    const input = allocatedInputs.get(tx.id) || { amount: 0, missing: true };
    sales.push({ tx, date, cost: cost.amount, costMissing: cost.missing,
      bill: paise(tx.total), cgst: central, sgst: state, igst: integrated, unclassified: unknown, output: tax,
      input: input.amount, inputMissing: input.missing, net: tax-input.amount });
  }
  sales.sort((a, b) => b.date.localeCompare(a.date));
  purchases.sort((a, b) => b.date.localeCompare(a.date));
  const sumSales = rows => rows.reduce((sum, row) => {
    for (const key of ['cost','bill','cgst','sgst','igst','unclassified','output']) sum[key] += row[key];
    sum.costMissing ||= row.costMissing;
    return sum;
  }, { cost:0,bill:0,cgst:0,sgst:0,igst:0,unclassified:0,output:0,costMissing:false });
  const retail = sumSales(sales.filter(r => r.tx.sale_type === 'retail'));
  const customers = new Map();
  for (const row of sales.filter(r => r.tx.sale_type === 'wholesale')) {
    const key = row.tx.customer_id || row.tx.customer_name || 'Unknown';
    const group = customers.get(key) || { name:row.tx.customer_name || 'Unknown customer', rows:[] };
    group.rows.push(row);
    customers.set(key, group);
  }
  const wholesale = [...customers.values()].map(group => ({ ...group, ...sumSales(group.rows) }))
    .sort((a,b) => a.name.localeCompare(b.name));
  return { sales, retail, wholesale, purchases, discrepancies, cgst, sgst, igst, unclassified, inputIgst, otherInput,
    output: cgst + sgst + igst + unclassified, netEstimate: cgst + sgst + igst + unclassified - inputIgst };
}
