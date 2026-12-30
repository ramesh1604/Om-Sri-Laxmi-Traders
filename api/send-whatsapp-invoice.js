export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  const accessToken = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY;
  const waToken = process.env.WHATSAPP_ACCESS_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const graphVersion = process.env.WHATSAPP_GRAPH_API_VERSION || 'v27.0';

  if (!accessToken || !supabaseUrl || !supabaseKey) {
    return res.status(401).json({ error: 'Sign in to the store before sending an invoice.' });
  }
  if (!waToken || !phoneNumberId) {
    return res.status(503).json({ error: 'WhatsApp Business Cloud API is not configured on Vercel. Add WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID to the project environment variables.' });
  }

  try {
    const auth = await fetch(`${supabaseUrl.replace(/\/$/, '')}/auth/v1/user`, {
      headers: { apikey: supabaseKey, Authorization: `Bearer ${accessToken}` },
    });
    if (!auth.ok) return res.status(401).json({ error: 'Your sign-in session is no longer valid. Sign in again.' });

    const { phone, invoiceNumber, pdfBase64 } = req.body || {};
    let recipient = String(phone || '').replace(/[^\d]/g, '');
    if (recipient.length === 10) recipient = `91${recipient}`;
    if (recipient.length < 8 || recipient.length > 15) return res.status(400).json({ error: 'The customer phone number is not valid for WhatsApp.' });
    if (typeof pdfBase64 !== 'string' || !pdfBase64 || pdfBase64.length > 16_000_000) {
      return res.status(400).json({ error: 'The generated invoice PDF is missing or too large to send.' });
    }
    const pdf = Buffer.from(pdfBase64, 'base64');
    if (pdf.length < 5 || pdf.subarray(0, 4).toString() !== '%PDF') return res.status(400).json({ error: 'The invoice PDF could not be read.' });

    const form = new FormData();
    form.append('messaging_product', 'whatsapp');
    form.append('type', 'application/pdf');
    form.append('file', new Blob([pdf], { type: 'application/pdf' }), `${String(invoiceNumber || 'invoice').replace(/[^\w.-]/g, '-')}.pdf`);
    const mediaResponse = await fetch(`https://graph.facebook.com/${graphVersion}/${phoneNumberId}/media`, {
      method: 'POST', headers: { Authorization: `Bearer ${waToken}` }, body: form,
    });
    const media = await mediaResponse.json();
    if (!mediaResponse.ok || !media.id) {
      return res.status(502).json({ error: media.error?.message || 'WhatsApp could not upload the invoice PDF.' });
    }

    const filename = `${String(invoiceNumber || 'invoice').replace(/[^\w.-]/g, '-')}.pdf`;
    const templateName = process.env.WHATSAPP_DOCUMENT_TEMPLATE_NAME;
    const message = templateName ? {
      messaging_product: 'whatsapp', recipient_type: 'individual', to: recipient,
      type: 'template', template: {
        name: templateName,
        language: { code: process.env.WHATSAPP_TEMPLATE_LANGUAGE || 'en_US' },
        components: [
          { type: 'header', parameters: [{ type: 'document', document: { id: media.id, filename } }] },
          { type: 'body', parameters: [{ type: 'text', text: String(invoiceNumber || 'invoice') }] },
        ],
      },
    } : {
      messaging_product: 'whatsapp', recipient_type: 'individual', to: recipient,
      type: 'document', document: { id: media.id, filename, caption: `Invoice ${invoiceNumber || ''} from Om Sri Laxmi Traders.`.trim() },
    };
    const sendResponse = await fetch(`https://graph.facebook.com/${graphVersion}/${phoneNumberId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${waToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(message),
    });
    const sent = await sendResponse.json();
    if (!sendResponse.ok) return res.status(502).json({ error: sent.error?.message || 'WhatsApp did not accept the invoice message.' });
    return res.status(200).json({ ok: true, messageId: sent.messages?.[0]?.id || null });
  } catch (error) {
    return res.status(500).json({ error: error?.message || 'Could not send the WhatsApp invoice.' });
  }
}
