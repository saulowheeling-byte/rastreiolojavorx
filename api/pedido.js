// Busca na Yampi o pedido que tem este código de rastreio e devolve só dados "seguros" p/ exibir.
// Credenciais ficam em variáveis de ambiente da Vercel (nunca no código):
//   YAMPI_ALIAS, YAMPI_TOKEN, YAMPI_SECRET
const BASE = 'https://api.dooki.com.br/v2';
const INCLUDES = ['customer,items,shipping_address', 'customer,items,address', 'customer,items', 'customer'];
const val = (o) => (o && typeof o === 'object' && 'data' in o ? o.data : o);
const mascara = (s) => String(s || '').replace(/\D/g, '');
const cep = (z) => { const d = mascara(z); return d.length === 8 ? `${d.slice(0, 5)}-***` : ''; };

async function yampi(path, qs) {
  const url = `${BASE}/${process.env.YAMPI_ALIAS}${path}?${new URLSearchParams(qs)}`;
  const r = await fetch(url, { headers: { 'User-Token': process.env.YAMPI_TOKEN, 'User-Secret-Key': process.env.YAMPI_SECRET, Accept: 'application/json' } });
  return { ok: r.ok, status: r.status, json: await r.json().catch(() => ({})) };
}

export const config = { maxDuration: 20 };

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const code = String(req.query.codigo || '').replace(/\s/g, '').toUpperCase();
  if (!/^[A-Z0-9]{8,40}$/.test(code)) return res.status(400).json({ erro: 'Código inválido' });
  if (!process.env.YAMPI_ALIAS || !process.env.YAMPI_TOKEN || !process.env.YAMPI_SECRET) return res.status(200).json({ pedido: null, erro: 'Yampi não configurada' });
  try {
    let resp;
    for (const inc of INCLUDES) {
      resp = await yampi('/orders', { q: code, include: inc, limit: 15 });
      if (resp.ok) break;
    }
    if (req.query.debug === '1') {
      // Mostra só a ESTRUTURA (chaves), sem dados pessoais, p/ ajustar se a Yampi mudar algo
      const first = (resp.json.data || [])[0] || null;
      return res.status(200).json({ status: resp.status, total: (resp.json.data || []).length, chaves: first && Object.keys(first), chavesCliente: first && Object.keys(val(first.customer) || {}), msg: resp.json.message });
    }
    if (!resp.ok) return res.status(200).json({ pedido: null });
    const o = (resp.json.data || []).find((x) => String(x.track_code || '').toUpperCase() === code);
    if (!o) return res.status(200).json({ pedido: null });

    const c = val(o.customer) || {};
    const a0 = val(o.shipping_address) || o.address || {};
    const a = Array.isArray(a0) ? a0[0] || {} : a0;
    const items = (val(o.items) || []).map((i) => {
      const nome = i.name || i.product_name || val(i.sku)?.title || val(i.sku)?.name || i.item_sku || 'Produto';
      return { nome: String(nome), qtd: i.quantity || 1 };
    });
    const st = val(o.status) || {};
    const dt = o.created_at && (o.created_at.date || o.created_at);
    res.setHeader('Cache-Control', 's-maxage=60, stale-while-revalidate=300');
    res.status(200).json({
      pedido: {
        numero: o.number || o.id,
        cliente: c.first_name || String(c.name || '').split(' ')[0] || '',
        status: st.name || '',
        data: dt ? String(dt).slice(0, 10) : '',
        itens: items,
        // Endereço PARCIAL de propósito: o link é público, então não expomos rua/número/CPF/telefone/e-mail
        entrega: { bairro: a.neighborhood || '', cidade: a.city || '', uf: a.uf || '', cep: cep(a.zipcode || a.zip_code) },
      },
    });
  } catch (e) { res.status(200).json({ pedido: null }); }
}
