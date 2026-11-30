// Função serverless (Vercel). A chave fica na variável de ambiente TRACK17_KEY, nunca no site.
const API = 'https://api.17track.net/track/v2.2';
const H = () => ({ '17token': process.env.TRACK17_KEY, 'Content-Type': 'application/json' });
const post = async (path, body) => (await fetch(`${API}/${path}`, { method: 'POST', headers: H(), body: JSON.stringify(body) })).json();
const ETAPA = { InfoReceived: 0, InTransit: 1, AvailableForPickup: 2, OutForDelivery: 2, Delivered: 3 };
const TXT = { InfoReceived: 'Objeto postado', InTransit: 'Em trânsito', OutForDelivery: 'Saiu para entrega', Delivered: 'Entregue', AvailableForPickup: 'Disponível para retirada', DeliveryFailure: 'Falha na entrega', Exception: 'Problema na entrega', NotFound: 'Ainda sem informações' };

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 's-maxage=600, stale-while-revalidate=1800');
  const code = String(req.query.codigo || '').replace(/\s/g, '').toUpperCase();
  if (!/^[A-Z0-9]{8,40}$/.test(code)) return res.status(400).json({ erro: 'Código inválido' });
  if (!process.env.TRACK17_KEY) return res.status(500).json({ erro: 'Chave não configurada' });
  try {
    await post('register', [{ number: code }]); // se já estiver registrado, a API só recusa e seguimos
    const r = await post('gettrackinfo', [{ number: code }]);
    const info = r?.data?.accepted?.[0]?.track_info;
    if (!info) return res.status(200).json({ eventos: [], etapa: -1 });
    const st = info.latest_status?.status || 'NotFound';
    const ev = (info.tracking?.providers || []).flatMap(p => p.events || [])
      .sort((a, b) => new Date(b.time_iso) - new Date(a.time_iso)).slice(0, 15)
      .map(e => ({ data: new Date(e.time_iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }), status: e.description, local: e.location || '' }));
    if (!ev.length) ev.push({ data: '', status: TXT[st] || st, local: '' });
    res.status(200).json({ eventos: ev, etapa: ETAPA[st] ?? (st === 'NotFound' ? -1 : 1) });
  } catch (e) { res.status(200).json({ eventos: [], etapa: -1 }); }
}
