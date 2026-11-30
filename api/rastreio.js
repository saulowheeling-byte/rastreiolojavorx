// Função serverless (Vercel). Chaves ficam em variáveis de ambiente, nunca no site.
const API = 'https://api.17track.net/track/v2.2';
const H = () => ({ '17token': process.env.TRACK17_KEY, 'Content-Type': 'application/json' });
const post = async (path, body) => (await fetch(`${API}/${path}`, { method: 'POST', headers: H(), body: JSON.stringify(body) })).json();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ETAPA = { InfoReceived: 0, InTransit: 1, AvailableForPickup: 2, OutForDelivery: 2, Delivered: 3 };
const TXT = { InfoReceived: 'Objeto postado', InTransit: 'Em trânsito', OutForDelivery: 'Saiu para entrega', Delivered: 'Entregue', AvailableForPickup: 'Disponível para retirada', DeliveryFailure: 'Falha na entrega', Exception: 'Problema na entrega' };

const etapaPorTexto = t => { t = (t || '').toLowerCase(); return /entregue ao destinat|objeto entregue/.test(t) ? 3 : /saiu para entrega/.test(t) ? 2 : /postado/.test(t) ? 0 : 1; };

// Correios: o Link&Track traz o destino de cada encaminhamento. Se falhar, cai no 17track.
async function correios(code) {
  try {
    const u = process.env.LINKETRACK_USER || 'teste';
    const t = process.env.LINKETRACK_TOKEN || '1abcd00b2731640e886fb41a8a9671ad1434c599dbaa0a0de9a5aa619f29a83f';
    const j = await (await fetch(`https://api.linketrack.com/track/json?user=${u}&token=${t}&codigo=${code}`)).json();
    if (!j.eventos?.length) return null;
    const eventos = j.eventos.slice(0, 15).map(e => {
      const d = (e.subStatus || []).find(s => /^destino/i.test(s));
      return { data: `${e.data || ''} ${e.hora || ''}`.trim(), status: e.status, local: e.local || '', destino: d ? d.replace(/^destino:\s*/i, '') : '' };
    });
    return { eventos, etapa: etapaPorTexto(eventos[0].status) };
  } catch (e) { return null; }
}

async function track17(code, debug) {
  const reg = await post('register', [{ number: code }]); // se já estiver registrado, só recusa e seguimos
  let r;
  for (let i = 0; i < 3; i++) { // código novo leva alguns segundos para ser buscado
    r = await post('gettrackinfo', [{ number: code }]);
    const ok = r?.data?.accepted?.[0]?.track_info?.tracking?.providers?.some(p => p.events?.length);
    if (ok) break;
    if (i < 2) await sleep(2500);
  }
  if (debug) return { debug: { reg, r } };
  const info = r?.data?.accepted?.[0]?.track_info;
  if (!info) return { eventos: [], etapa: -1 };
  const st = info.latest_status?.status || 'NotFound';
  const eventos = (info.tracking?.providers || []).flatMap(p => p.events || [])
    .sort((a, b) => new Date(b.time_iso) - new Date(a.time_iso)).slice(0, 15)
    .map(e => ({ data: new Date(e.time_iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }), status: e.description, local: e.location || '', destino: '' }));
  if (!eventos.length && TXT[st]) eventos.push({ data: '', status: TXT[st], local: '', destino: '' });
  return { eventos, etapa: ETAPA[st] ?? (eventos.length ? 1 : -1) };
}

export default async function handler(req, res) {
  const code = String(req.query.codigo || '').replace(/\s/g, '').toUpperCase();
  if (!/^[A-Z0-9]{8,40}$/.test(code)) return res.status(400).json({ erro: 'Código inválido' });
  try {
    let out = /^[A-Z]{2}\d{9}BR$/.test(code) ? await correios(code) : null;
    if (!out) {
      if (!process.env.TRACK17_KEY) return res.status(500).json({ erro: 'Chave não configurada' });
      out = await track17(code, req.query.debug === '1');
    }
    // só guarda em cache quando há histórico (resposta vazia não pode ficar presa)
    res.setHeader('Cache-Control', out.eventos?.length ? 's-maxage=300, stale-while-revalidate=900' : 'no-store');
    res.status(200).json(out);
  } catch (e) { res.setHeader('Cache-Control', 'no-store'); res.status(200).json({ eventos: [], etapa: -1, erro: 'falha' }); }
}
