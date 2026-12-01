// Função serverless (Vercel). Chaves ficam em variáveis de ambiente, nunca no site.
const API = 'https://api.17track.net/track/v2.2';
const H = () => ({ '17token': process.env.TRACK17_KEY, 'Content-Type': 'application/json' });
const post = async (path, body) => (await fetch(`${API}/${path}`, { method: 'POST', headers: H(), body: JSON.stringify(body) })).json();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const SPX = /^(BR\d{11,14}[A-Z]?|SPXBR[A-Z0-9]+)$/;
const CORREIOS = /^[A-Z]{2}\d{9}BR$/;
const ETAPA = { InfoReceived: 0, InTransit: 1, AvailableForPickup: 2, OutForDelivery: 2, Delivered: 3 };
const TXT = { InfoReceived: 'Objeto postado', InTransit: 'Em trânsito', OutForDelivery: 'Saiu para entrega', Delivered: 'Entregue', AvailableForPickup: 'Disponível para retirada', DeliveryFailure: 'Falha na entrega', Exception: 'Problema na entrega' };
const etapaPorTexto = t => { t = (t || '').toLowerCase(); return /entregue ao destinat|objeto entregue/.test(t) ? 3 : /saiu para entrega/.test(t) ? 2 : /postado/.test(t) ? 0 : 1; };
const fmtIso = s => { const m = String(s || '').match(/(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/); return m ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}:${m[5]}` : ''; };

// Correios (fonte 1): a mesma consulta que o site oficial usa, com origem e destino de cada movimentação.
async function correiosOficial(code, dbg) {
  try {
    const r = await fetch(`https://proxyapp.correios.com.br/v1/sro-rastro/${code}`, { headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0', Origin: 'https://rastreamento.correios.com.br', Referer: 'https://rastreamento.correios.com.br/' } });
    const j = await r.json();
    dbg.oficial = j;
    const ev = j?.objetos?.[0]?.eventos;
    if (!ev?.length) return null;
    const end = u => { const e = u?.endereco; return e?.cidade ? `${u.tipo ? u.tipo + ' - ' : ''}${e.cidade} - ${e.uf || ''}`.replace(/ - $/, '') : ''; };
    const eventos = ev.slice(0, 20).map(e => ({ data: fmtIso(e.dtHrCriado), status: e.descricao, local: end(e.unidade), destino: end(e.unidadeDestino) }));
    return { eventos, etapa: etapaPorTexto(eventos[0].status) };
  } catch (e) { dbg.oficial = 'falhou'; return null; }
}

// Correios (fonte 2): Link&Track.
async function correiosLT(code, dbg) {
  try {
    const u = process.env.LINKETRACK_USER || 'teste';
    const t = process.env.LINKETRACK_TOKEN || '1abcd00b2731640e886fb41a8a9671ad1434c599dbaa0a0de9a5aa619f29a83f';
    const j = await (await fetch(`https://api.linketrack.com/track/json?user=${u}&token=${t}&codigo=${code}`)).json();
    dbg.linketrack = j;
    if (!j.eventos?.length) return null;
    const eventos = j.eventos.slice(0, 20).map(e => {
      const d = (e.subStatus || []).find(s => /^destino/i.test(s));
      return { data: `${e.data || ''} ${e.hora || ''}`.trim(), status: e.status, local: e.local || '', destino: d ? d.replace(/^destino:\s*/i, '') : '' };
    });
    return { eventos, etapa: etapaPorTexto(eventos[0].status) };
  } catch (e) { dbg.linketrack = 'falhou'; return null; }
}

let spxCache, spxInfo = {};
// O 17track confunde o código da Shopee com a Loggi; descobrimos o número da SPX Brasil na lista deles.
async function spxCarrier() {
  if (process.env.TRACK17_SPX_CARRIER) return Number(process.env.TRACK17_SPX_CARRIER);
  if (spxCache !== undefined) return spxCache;
  try {
    const list = await (await fetch('https://res.17track.net/asset/carrier/info/apicarrier.all.json')).json();
    const arr = (Array.isArray(list) ? list : Object.values(list)).filter(c => c && c.key);
    const nome = c => String(c._name || c.name || '');
    const cand = arr.filter(c => /spx|shopee/i.test(nome(c)));
    const br = cand.filter(c => /brazil|brasil|\bBR\b/i.test(JSON.stringify(c)));
    const pick = br[0] || null;
    spxInfo = { candidatos: cand.slice(0, 8).map(c => [c.key, nome(c)]), escolhido: pick ? [pick.key, nome(pick)] : null };
    spxCache = pick ? Number(pick.key) : null;
  } catch (e) { spxInfo = { erro: 'lista indisponivel' }; spxCache = null; }
  return spxCache;
}

async function track17(code, debug) {
  const spx = SPX.test(code) ? await spxCarrier() : null;
  const reg = await post('register', [spx ? { number: code, carrier: spx } : { number: code }]);
  let r;
  const dbg = {};
  const mudou = () => r?.data?.accepted?.[0]?.carrier !== spx;
  if (spx) {
    r = await post('gettrackinfo', [{ number: code }]);
    if (mudou()) {
      dbg.changecarrier = await post('changecarrier', [{ number: code, carrier: spx }]);
      await sleep(2000);
      r = await post('gettrackinfo', [{ number: code }]);
      if (mudou()) {
        dbg.deltrack = await post('deltrack', [{ number: code }]);
        dbg.register2 = await post('register', [{ number: code, carrier: spx }]);
        await sleep(3000);
      }
    }
  }
  for (let i = 0; i < 3; i++) {
    r = await post('gettrackinfo', [{ number: code }]);
    const ok = r?.data?.accepted?.[0]?.track_info?.tracking?.providers?.some(p => p.events?.length);
    if (ok) break;
    if (i < 2) await sleep(3000);
  }
  if (debug) return { debug: { spx, spxInfo, dbg, reg, r } };
  const info = r?.data?.accepted?.[0]?.track_info;
  if (!info) return { eventos: [], etapa: -1 };
  const st = info.latest_status?.status || 'NotFound';
  const fmt = iso => new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' });
  const eventos = (info.tracking?.providers || []).flatMap(p => p.events || [])
    .sort((a, b) => new Date(b.time_iso) - new Date(a.time_iso)).slice(0, 30)
    .map(e => ({ data: fmt(e.time_iso), status: e.description, local: e.location || '', destino: '' }));
  if (!eventos.length && TXT[st]) eventos.push({ data: '', status: TXT[st], local: '', destino: '' });
  return { eventos, etapa: ETAPA[st] ?? (eventos.length ? 1 : -1) };
}

export const config = { maxDuration: 30 };

export default async function handler(req, res) {
  const code = String(req.query.codigo || '').replace(/\s/g, '').toUpperCase();
  if (!/^[A-Z0-9]{8,40}$/.test(code)) return res.status(400).json({ erro: 'Código inválido' });
  const debug = req.query.debug === '1';
  try {
    let out = null;
    if (CORREIOS.test(code)) {
      const dbg = {};
      out = (await correiosOficial(code, dbg)) || (await correiosLT(code, dbg));
      if (debug) return res.status(200).json({ debug: { achou: !!out, bruto: JSON.stringify(dbg).slice(0, 3000) } });
    }
    if (!out) {
      if (!process.env.TRACK17_KEY) return res.status(500).json({ erro: 'Chave não configurada' });
      out = await track17(code, debug);
    }
    res.setHeader('Cache-Control', out.eventos?.length ? 's-maxage=300, stale-while-revalidate=900' : 'no-store');
    res.status(200).json(out);
  } catch (e) { res.setHeader('Cache-Control', 'no-store'); res.status(200).json({ eventos: [], etapa: -1, erro: 'falha' }); }
}
