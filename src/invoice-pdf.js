import html2canvas from 'html2canvas';
import { jsPDF } from 'jspdf';

// Lay out each sheet in the invoice document before rendering it. This keeps
// table headings and whole rows together on long invoices.
export async function renderA4Invoice(html, filename) {
  const frame = document.createElement('iframe');
  frame.className = 'invoice-pdf-render-frame';
  frame.setAttribute('aria-hidden', 'true');
  document.body.append(frame);
  try {
    await new Promise((resolve, reject) => {
      frame.onload = resolve;
      frame.onerror = () => reject(new Error('Could not load the invoice layout.'));
      frame.srcdoc = html;
    });
    const doc = frame.contentDocument;
    await doc.fonts?.ready;
    const source = doc.querySelector('.invoice-page');
    if (!source) throw new Error('Invoice layout is missing.');
    const style = doc.createElement('style');
    style.textContent = `html,body{width:188mm!important;min-height:0!important;margin:0!important;padding:0!important}
      .pdf-sheet{display:block!important;width:188mm!important;min-height:0!important;margin:0!important;padding:0!important}
      .pdf-sheet .invoice-footer{margin-top:14px;break-inside:avoid}
      .pdf-sheet .bank-name{white-space:normal}
      .pdf-sheet table{table-layout:fixed;width:100%}
      .pdf-sheet th:first-child,.pdf-sheet td:first-child{width:25%}
      .pdf-sheet th,.pdf-sheet td{padding:5px 3px;font-size:10px;overflow-wrap:anywhere}
      .pdf-sheet th{font-size:9px;white-space:normal!important}
      .pdf-sheet td.num{white-space:normal!important}
      .pdf-sheet .settlement{grid-template-columns:minmax(0,1fr) 220px}`;
    doc.head.append(style);
    const header = source.querySelector('header');
    const customer = source.querySelector('.customer-meta');
    const table = source.querySelector('table');
    const settlement = source.querySelector('.settlement');
    const footer = source.querySelector('.invoice-footer');
    const rows = [...table.tBodies[0].rows];
    const sheets = [];
    const maxHeight = 275 * 96 / 25.4;
    let sheet, body;
    function addSheet(first = false, withTable = true) {
      sheet = doc.createElement('main');
      sheet.className = 'invoice-page pdf-sheet';
      sheet.append(header.cloneNode(true));
      if (first) sheet.append(customer.cloneNode(true));
      body = null;
      if (withTable) {
        const copy = table.cloneNode(false);
        copy.append(table.tHead.cloneNode(true));
        body = doc.createElement('tbody');
        copy.append(body);
        sheet.append(copy);
      }
      doc.body.append(sheet);
      sheets.push(sheet);
    }
    const tooTall = () => sheet.getBoundingClientRect().height > maxHeight;
    source.remove();
    addSheet(true);
    for (const row of rows) {
      const copy = row.cloneNode(true);
      body.append(copy);
      if (tooTall() && body.rows.length > 1) {
        copy.remove();
        addSheet();
        body.append(copy);
      }
    }
    const end = doc.createElement('div');
    end.append(settlement.cloneNode(true), footer.cloneNode(true));
    sheet.append(end);
    if (tooTall()) {
      end.remove();
      addSheet(false, false);
      sheet.append(end);
    }
    const pdf = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait', compress: true });
    for (let i = 0; i < sheets.length; i++) {
      const node = sheets[i];
      const canvas = await html2canvas(node, { scale: 2, backgroundColor: '#ffffff', logging: false,
        width: Math.ceil(188 * 96 / 25.4), height: Math.ceil(maxHeight), windowWidth: 900 });
      if (i) pdf.addPage('a4', 'portrait');
      pdf.addImage(canvas.toDataURL('image/jpeg', 0.97), 'JPEG', 11, 11, 188, 275);
      canvas.width = canvas.height = 0;
    }
    return pdf.output('blob');
  } finally {
    frame.remove();
  }
}
