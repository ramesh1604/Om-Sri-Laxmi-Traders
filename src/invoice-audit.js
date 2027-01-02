const round = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

export function auditInvoices(invoices, items, products) {
  const inventory = new Map(products.map(p => [p.id, p]));
  const linesByInvoice = new Map();
  for (const item of items) {
    if (!(Number(item.quantity) > 0)) continue;
    const list = linesByInvoice.get(item.transaction_id) || [];
    list.push(item);
    linesByInvoice.set(item.transaction_id, list);
  }
  return invoices.map(invoice => {
    let expectedTotal = 0, expectedSubtotal = 0, expectedTax = 0, expectedDiscount = 0, missing = false;
    const lines = (linesByInvoice.get(invoice.id) || []).map(item => {
      const product = inventory.get(item.inventory_ref || item.product_id);
      if (!product || !(Number(product.mrp) > 0)) {
        missing = true;
        return { item, missing: true, changed: true };
      }
      const qty = Number(item.quantity), discount = Number(item.sale_discount_rate || 0);
      const inclusive = round(Number(product.mrp) * (1 - discount / 100));
      const unit = round(inclusive / 1.05), total = round(inclusive * qty);
      const net = round(unit * qty), tax = round((inclusive - unit) * qty);
      expectedTotal = round(expectedTotal + total);
      expectedSubtotal = round(expectedSubtotal + net);
      expectedTax = round(expectedTax + tax);
      expectedDiscount = round(expectedDiscount + round((Number(product.mrp) - inclusive) * qty));
      const changed = Math.abs(Number(item.mrp) - Number(product.mrp)) >= .005 ||
        Math.abs(Number(item.unit_price) - unit) >= .005 ||
        Math.abs(Number(item.item_total) - total) >= .005 ||
        Math.abs(Number(item.net_value) - net) >= .005 ||
        Math.abs(Number(item.gst_amount) - tax) >= .005;
      return { item, product, unit, total, discount, changed };
    });
    const changed = missing || lines.some(line => line.changed) ||
      (!missing && (Math.abs(Number(invoice.total) - expectedTotal) >= .005 ||
        Math.abs(Number(invoice.subtotal) - expectedSubtotal) >= .005 ||
        Math.abs(Number(invoice.tax) - expectedTax) >= .005 ||
        Math.abs(Number(invoice.discount_amount) - expectedDiscount) >= .005));
    return { invoice, lines, missing, expectedTotal, changed,
      canRepair: changed && lines.length > 0 && !missing && Number(invoice.amount_paid || 0) <= expectedTotal };
  });
}

export async function openInvoiceAudit({ db, dbAll, currency, escapeHtml, loadData, renderApp, toast }) {
  const dialog = document.createElement('dialog');
  dialog.className = 'modal invoice-audit-dialog';
  dialog.innerHTML = '<section class="modal-card"><h2>Invoice inventory audit</h2><p>Loading saved invoices and inventory…</p><button type="button" class="secondary" data-close>Close</button></section>';
  document.body.append(dialog);
  dialog.showModal();
  dialog.onclick = e => { if (e.target.closest('[data-close]')) dialog.close(); };
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  let results = [];
  async function refresh() {
    const [invoices, items, products] = await Promise.all([
      dbAll('transactions?select=*&type=eq.sale&sale_type=eq.wholesale&order=created_at.desc,id.asc'),
      dbAll('transaction_items?select=*&order=id.asc'), dbAll('products?select=*&order=id.asc')
    ]);
    results = auditInvoices(invoices, items, products);
    draw();
  }
  function draw() {
    const issues = results.filter(r => r.changed || !r.lines.length);
    dialog.innerHTML = `<section class="modal-card"><div class="panel-head"><div><h2>Invoice inventory audit</h2><p>Current inventory MRP, saved discounts and 5% GST.</p></div><button type="button" class="secondary" data-close>Close</button></div>
      <p>${results.length} invoices checked · ${issues.length} need review</p>
      <label>Find customer or invoice<input data-search placeholder="Customer or invoice number" /></label>
      <label class="audit-toggle"><input type="checkbox" data-matching /> Show matching invoices</label>
      <div class="audit-list"></div><div class="modal-actions"><button type="button" class="primary" data-all>Reconcile all eligible invoices</button></div>
      <p class="muted" data-status></p></section>`;
    const list = dialog.querySelector('.audit-list');
    function filter() {
      const query = dialog.querySelector('[data-search]').value.trim().toLowerCase();
      const candidates = dialog.querySelector('[data-matching]').checked ? results : issues;
      const visible = candidates.filter(({ invoice }) => `${invoice.customer_name || ''} ${invoice.reference || ''}`.toLowerCase().includes(query));
      list.innerHTML = visible.map(({ invoice, lines, missing, expectedTotal, canRepair, changed }) => `<details class="audit-entry">
        <summary><b>${escapeHtml(invoice.reference || 'Invoice')}</b> · ${escapeHtml(invoice.customer_name || 'Customer')} · ${missing ? 'Missing inventory link' : canRepair ? 'Review difference' : Number(invoice.amount_paid || 0) > expectedTotal ? 'Payment needs review' : 'Matching'}</summary>
        <p>Saved total ${currency(invoice.total)} · ${missing ? 'Expected total unavailable' : 'Inventory total ' + currency(expectedTotal)}</p>
        <div class="table-wrap"><table><thead><tr><th>Article</th><th>Saved MRP</th><th>Inventory MRP</th><th>Discount</th><th>Expected total</th></tr></thead>
        <tbody>${lines.map(({ item, product, total, discount, missing: absent }) => `<tr><td>${escapeHtml(item.product_name)}</td><td>${currency(item.mrp)}</td><td>${absent ? 'Not linked' : currency(product.mrp)}</td><td>${absent ? '—' : discount + '%'}</td><td>${absent ? '—' : currency(total)}</td></tr>`).join('')}</tbody></table></div>
        ${canRepair ? `<button type="button" class="secondary" data-repair="${invoice.id}">Reconcile invoice</button>` : changed ? '<p class="muted">Review missing links or recorded payments before correcting this invoice.</p>' : '<p class="muted">This invoice matches inventory.</p>'}
      </details>`).join('') || '<p>No differences found for this search.</p>';
    }
    dialog.querySelector('[data-search]').oninput = filter;
    dialog.querySelector('[data-matching]').onchange = filter;
    dialog.querySelector('[data-all]').disabled = !issues.some(r => r.canRepair);
    filter();
  }
  async function repair(ids) {
    if (!ids.length || !window.confirm(`Recalculate ${ids.length} invoice(s) using current inventory MRP? This changes saved invoice totals and customer balances. Recorded payments and stock quantities will stay unchanged.`)) return;
    const status = dialog.querySelector('[data-status]');
    dialog.querySelectorAll('button').forEach(b => b.disabled = true);
    let done = 0;
    try {
      for (const id of ids) {
        status.textContent = `Reconciled ${done} of ${ids.length}…`;
        await db('rpc/reconcile_wholesale_invoice', { method: 'POST', body: JSON.stringify({ p_transaction_id: id }) });
        done++;
      }
      await loadData();
      renderApp();
      await refresh();
      dialog.querySelector('[data-status]').textContent = `${done} invoice(s) reconciled.`;
    } catch (error) {
      status.textContent = `${done} reconciled. ${error.message.includes('reconcile_wholesale_invoice') ? 'Run the 20270105_reconcile_wholesale_invoices.sql migration in Supabase.' : error.message}`;
      dialog.querySelectorAll('button').forEach(b => b.disabled = false);
      if (done) { await loadData(); renderApp(); }
    }
  }
  dialog.addEventListener('click', e => {
    const one = e.target.closest('[data-repair]');
    if (one) repair([one.dataset.repair]);
    if (e.target.closest('[data-all]')) repair(results.filter(r => r.canRepair).map(r => r.invoice.id));
  });
  try { await refresh(); }
  catch (error) {
    dialog.innerHTML = `<section class="modal-card"><h2>Invoice audit unavailable</h2><p>${escapeHtml(error.message)}</p><button type="button" class="secondary" data-close>Close</button></section>`;
  }
}
