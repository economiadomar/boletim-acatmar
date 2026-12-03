// Controle de uso do app do Forum ACATMAR.
// POST /registro  -> grava/atualiza um aparelho (chave d:<id>)
// GET  /resumo?pin= -> totais + lista
// GET  /csv?pin=     -> planilha
// POST /voto        -> registra voto numa enquete (chave v:<enquete>:<id>, opcao na metadata)
// GET  /enquete?id= -> contagem de votos de uma enquete (publico)
// POST /avaliacao   -> grava a avaliacao do evento (chave av:<id>)
// GET  /avaliacoes?pin= -> respostas + medias (equipe) - avaliacao e ANONIMA
// POST /certificado  -> registra quem emitiu o certificado (chave c:<cpf>)
// GET  /certificados?pin=[&csv=1] -> lista de emissoes (equipe)
// POST /ficha       -> grava a ficha de associado (chave f:<quando>:<rand>) e avisa por e-mail
// GET  /fichas?pin=[&csv=1|&html=1] -> fichas recebidas (equipe)
// GET  /teste-aviso?pin= -> testa o caminho de e-mail (Brevo, com FormSubmit de reserva)
const ORIGENS = ['https://www.acatmar.org', 'https://acatmar.org'];

function cors(origin) {
  const o = ORIGENS.includes(origin) ? origin : ORIGENS[0];
  return {
    'Access-Control-Allow-Origin': o,
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400'
  };
}
const json = (data, origin, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors(origin) } });

const lim = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');

async function todos(env) {
  const out = [];
  let cursor;
  do {
    const r = await env.FORUM_APP.list({ prefix: 'd:', limit: 1000, cursor });
    for (const k of r.keys) out.push(k.name);
    cursor = r.list_complete ? null : r.cursor;
  } while (cursor);
  return out;
}

// Soma os votos de uma enquete usando a metadata das chaves (sem ler valor a valor).
async function apurar(env, enq) {
  const contagem = {};
  let total = 0, cursor;
  do {
    const r = await env.FORUM_APP.list({ prefix: 'v:' + enq + ':', limit: 1000, cursor });
    for (const k of r.keys) {
      const o = k.metadata && k.metadata.o;
      if (Number.isInteger(o)) { contagem[o] = (contagem[o] || 0) + 1; total++; }
    }
    cursor = r.list_complete ? null : r.cursor;
  } while (cursor);
  return { total, contagem };
}

// Aviso de nova ficha. Tenta o Brevo (e-mail proprio); se nao houver chave ou falhar, cai no FormSubmit.
const PARA_PADRAO = 'acatmarpresidencia@gmail.com';

function tabelaHtml(campos, quando) {
  const esc = x => String(x == null ? '' : x).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const linhas = Object.keys(campos).map(k =>
    '<tr><td style="padding:7px 12px;border-bottom:1px solid #eef2f5;color:#00727e;font-weight:600;width:38%;vertical-align:top">' +
    esc(k) + '</td><td style="padding:7px 12px;border-bottom:1px solid #eef2f5;color:#0a2540">' + esc(campos[k]) + '</td></tr>').join('');
  let data = quando;
  try { data = new Date(quando).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }); } catch (e) {}
  return '<div style="font-family:system-ui,Arial,sans-serif;max-width:640px">' +
    '<div style="background:#0a2540;color:#fff;padding:16px 20px;border-radius:12px 12px 0 0">' +
    '<b style="letter-spacing:.04em;text-transform:uppercase">Nova ficha de associado</b><br>' +
    '<span style="color:#9fd4e0;font-size:13px">Recebida em ' + esc(data) + '</span></div>' +
    '<table style="width:100%;border-collapse:collapse;background:#fff;font-size:14px">' + linhas + '</table>' +
    '<p style="color:#5a6e7a;font-size:13px;padding:12px 4px">A ficha tambem fica guardada no painel da ACATMAR.</p></div>';
}

async function avisar(env, { assunto, campos, quando, cc }) {
  if (env.BREVO_KEY) {
    try {
      const corpo = {
        sender: { name: 'Site ACATMAR', email: env.BREVO_REMETENTE || PARA_PADRAO },
        to: [{ email: env.AVISO_PARA || PARA_PADRAO }],
        subject: assunto,
        htmlContent: tabelaHtml(campos, quando),
        replyTo: { email: campos['E-mail'] || campos['E-mail '] || (env.AVISO_PARA || PARA_PADRAO) }
      };
      if (cc) corpo.cc = [{ email: cc }];
      const r = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: { 'api-key': env.BREVO_KEY, 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body: JSON.stringify(corpo)
      });
      if (r.ok) return { via: 'brevo' };
      return { via: 'brevo', erro: r.status, detalhe: (await r.text()).slice(0, 300) };
    } catch (e) {
      // cai para o FormSubmit
    }
  }
  try {
    const r = await fetch('https://formsubmit.co/ajax/dbf5453c958f231720ec8976f1e606ec', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify(Object.assign({ _subject: assunto, _template: 'table', _cc: cc || '' }, campos))
    });
    return { via: 'formsubmit', ok: r.ok };
  } catch (e) { return { via: 'nenhum', erro: String(e).slice(0, 120) }; }
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const origin = req.headers.get('Origin') || '';
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(origin) });

    if (url.pathname === '/registro' && req.method === 'POST') {
      let b;
      try { b = await req.json(); } catch (e) { return json({ erro: 'json' }, origin, 400); }
      const id = lim(b.id, 40);
      if (!id) return json({ erro: 'id' }, origin, 400);
      const chave = 'd:' + id;
      const antes = await env.FORUM_APP.get(chave, 'json');
      const agora = new Date().toISOString();
      const reg = {
        id,
        nome: lim(b.nome, 80) || (antes && antes.nome) || '',
        empresa: lim(b.empresa, 80) || (antes && antes.empresa) || '',
        cargo: lim(b.cargo, 80) || (antes && antes.cargo) || '',
        email: lim(b.email, 90) || (antes && antes.email) || '',
        fone: lim(b.fone, 30) || (antes && antes.fone) || '',
        tipo: lim(b.tipo, 40) || (antes && antes.tipo) || '',
        plataforma: lim(b.plataforma, 40) || (antes && antes.plataforma) || '',
        instalado: !!(b.instalado || (antes && antes.instalado)),
        aberturas: ((antes && antes.aberturas) || 0) + 1,
        primeiro: (antes && antes.primeiro) || agora,
        ultimo: agora,
        cidade: req.cf && req.cf.city ? String(req.cf.city).slice(0, 40) : (antes && antes.cidade) || ''
      };
      await env.FORUM_APP.put(chave, JSON.stringify(reg));
      return json({ ok: true, novo: !antes }, origin);
    }

    if ((url.pathname === '/resumo' || url.pathname === '/csv') && req.method === 'GET') {
      if (url.searchParams.get('pin') !== env.PAINEL_PIN) return json({ erro: 'pin' }, origin, 403);
      const chaves = await todos(env);
      const regs = [];
      for (let i = 0; i < chaves.length; i += 30) {
        const parte = await Promise.all(chaves.slice(i, i + 30).map(k => env.FORUM_APP.get(k, 'json')));
        for (const r of parte) if (r) regs.push(r);
      }
      regs.sort((a, b) => (b.primeiro || '').localeCompare(a.primeiro || ''));
      if (url.pathname === '/csv') {
        const esc = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
        const linhas = [['Nome', 'Empresa', 'Cargo', 'E-mail', 'WhatsApp', 'Perfil', 'Instalado', 'Aparelho', 'Cidade', 'Aberturas', 'Primeiro acesso', 'Ultimo acesso'].join(',')];
        for (const r of regs) linhas.push([r.nome, r.empresa, r.cargo, r.email, r.fone, r.tipo, r.instalado ? 'sim' : 'nao', r.plataforma, r.cidade, r.aberturas, r.primeiro, r.ultimo].map(esc).join(','));
        return new Response('﻿' + linhas.join('\n'), { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="app-forum-acatmar.csv"', ...cors(origin) } });
      }
      return json({
        total: regs.length,
        instalados: regs.filter(r => r.instalado).length,
        identificados: regs.filter(r => r.nome).length,
        lista: regs
      }, origin);
    }

    if (url.pathname === '/voto' && req.method === 'POST') {
      let b;
      try { b = await req.json(); } catch (e) { return json({ erro: 'json' }, origin, 400); }
      const enq = lim(b.enquete, 40);
      const id = lim(b.id, 40);
      const opc = Number(b.opcao);
      if (!enq || !id) return json({ erro: 'dados' }, origin, 400);
      if (!Number.isInteger(opc) || opc < 0 || opc > 15) return json({ erro: 'opcao' }, origin, 400);
      await env.FORUM_APP.put('v:' + enq + ':' + id, '1', { metadata: { o: opc } });
      const res = await apurar(env, enq);
      return json({ ok: true, ...res }, origin);
    }

    if (url.pathname === '/enquete' && req.method === 'GET') {
      const enq = lim(url.searchParams.get('id') || '', 40);
      if (!enq) return json({ erro: 'id' }, origin, 400);
      const res = await apurar(env, enq);
      return json(res, origin);
    }

    if (url.pathname === '/avaliacao' && req.method === 'POST') {
      let b;
      try { b = await req.json(); } catch (e) { return json({ erro: 'json' }, origin, 400); }
      const id = lim(b.id, 40);
      if (!id) return json({ erro: 'id' }, origin, 400);
      const notas = {}, escolhas = {};
      if (b.notas && typeof b.notas === 'object') {
        for (const k of Object.keys(b.notas).slice(0, 60)) {
          const n = Number(b.notas[k]);
          if (Number.isInteger(n) && n >= 0 && n <= 10) notas[lim(k, 40)] = n;
        }
      }
      if (b.escolhas && typeof b.escolhas === 'object') {
        for (const k of Object.keys(b.escolhas).slice(0, 30)) {
          const v = b.escolhas[k];
          if (Array.isArray(v)) escolhas[lim(k, 40)] = v.slice(0, 12).map(x => lim(String(x), 60));
          else escolhas[lim(k, 40)] = lim(String(v), 60);
        }
      }
      const reg = {
        id, notas, escolhas,
        comentario: lim(b.comentario, 1200),
        quando: new Date().toISOString(),
        cidade: (req.cf && req.cf.city) || ''
      };
      await env.FORUM_APP.put('av:' + id, JSON.stringify(reg));
      return json({ ok: true }, origin);
    }

    if (url.pathname === '/avaliacoes' && req.method === 'GET') {
      if ((url.searchParams.get('pin') || '') !== (env.PAINEL_PIN || '')) return json({ erro: 'pin' }, origin, 401);
      const nomes = [];
      let cursor;
      do {
        const r = await env.FORUM_APP.list({ prefix: 'av:', limit: 1000, cursor });
        for (const k of r.keys) nomes.push(k.name);
        cursor = r.list_complete ? null : r.cursor;
      } while (cursor);
      const regs = [];
      for (const n of nomes) {
        const v = await env.FORUM_APP.get(n, 'json');
        if (v) regs.push(v);
      }
      const soma = {}, qtd = {}, cont = {};
      for (const r of regs) {
        for (const k of Object.keys(r.notas || {})) {
          soma[k] = (soma[k] || 0) + r.notas[k]; qtd[k] = (qtd[k] || 0) + 1;
        }
        for (const k of Object.keys(r.escolhas || {})) {
          const v = r.escolhas[k];
          const arr = Array.isArray(v) ? v : [v];
          cont[k] = cont[k] || {};
          for (const x of arr) if (x) cont[k][x] = (cont[k][x] || 0) + 1;
        }
      }
      const medias = {};
      for (const k of Object.keys(soma)) medias[k] = { media: soma[k] / qtd[k], respostas: qtd[k] };
      return json({ total: regs.length, medias, contagens: cont,
                    comentarios: regs.filter(r => r.comentario).map(r => ({ texto: r.comentario, quando: r.quando })) }, origin);
    }

    if (url.pathname === '/certificado' && req.method === 'POST') {
      let b;
      try { b = await req.json(); } catch (e) { return json({ erro: 'json' }, origin, 400); }
      const id = lim(b.id, 40);
      const nome = lim(b.nome, 90);
      const cpf = lim(b.cpf, 14).replace(/\D/g, '');
      if (!id || !nome || cpf.length !== 11) return json({ erro: 'dados' }, origin, 400);
      await env.FORUM_APP.put('c:' + cpf, JSON.stringify({
        nome, cpf, id,
        empresa: lim(b.empresa, 90),
        cnpj: lim(b.cnpj, 18).replace(/\D/g, ''),
        quando: new Date().toISOString()
      }));
      return json({ ok: true }, origin);
    }

    if (url.pathname === '/certificados' && req.method === 'GET') {
      if ((url.searchParams.get('pin') || '') !== (env.PAINEL_PIN || '')) return json({ erro: 'pin' }, origin, 401);
      const nomes = [];
      let cursor;
      do {
        const r = await env.FORUM_APP.list({ prefix: 'c:', limit: 1000, cursor });
        for (const k of r.keys) nomes.push(k.name);
        cursor = r.list_complete ? null : r.cursor;
      } while (cursor);
      const regs = [];
      for (const n of nomes) { const v = await env.FORUM_APP.get(n, 'json'); if (v) regs.push(v); }
      regs.sort((a, b2) => (a.quando < b2.quando ? 1 : -1));
      if (url.searchParams.get('csv')) {
        const linhas = ['nome;cpf;empresa;cnpj;quando'].concat(
          regs.map(r => [r.nome, r.cpf, r.empresa || '', r.cnpj || '', r.quando].map(x => String(x).replace(/;/g, ',')).join(';')));
        return new Response('\ufeff' + linhas.join('\n'), { headers: { 'Content-Type': 'text/csv; charset=utf-8', ...cors(origin) } });
      }
      return json({ total: regs.length, lista: regs }, origin);
    }

    // ---- ficha de associado: grava primeiro, avisa depois ----
    if (url.pathname === '/ficha' && req.method === 'POST') {
      const tipo = req.headers.get('Content-Type') || '';
      let dados = {};
      try {
        if (tipo.includes('application/json')) {
          dados = await req.json();
        } else {
          const fd = await req.formData();
          for (const [k, v] of fd.entries()) if (typeof v === 'string') dados[k] = v;
        }
      } catch (e) { return json({ erro: 'corpo' }, origin, 400); }

      const ajax = tipo.includes('application/json');
      const destino = (() => {
        const n = String(dados._next || '');
        return /^https:\/\/(www\.)?acatmar\.org\//.test(n) ? n : 'https://www.acatmar.org/obrigado.html';
      })();

      // honeypot: finge que deu certo e nao grava
      if (String(dados._honey || '').trim() !== '') {
        return ajax ? json({ ok: true }, origin) : Response.redirect(destino, 303);
      }

      const campos = {};
      for (const k of Object.keys(dados)) {
        if (k.charAt(0) === '_') continue;
        const v = String(dados[k] == null ? '' : dados[k]).slice(0, 2000);
        if (v.trim() !== '') campos[k] = v;
      }
      if (Object.keys(campos).length === 0) return json({ erro: 'vazio' }, origin, 400);

      const quando = new Date().toISOString();
      const reg = {
        quando,
        campos,
        origem: lim(req.headers.get('Referer') || '', 200),
        cidade: (req.cf && req.cf.city) || '',
        pais: (req.cf && req.cf.country) || ''
      };
      const chave = 'f:' + quando + ':' + Math.random().toString(36).slice(2, 8);
      await env.FORUM_APP.put(chave, JSON.stringify(reg));

      // aviso por e-mail: se falhar, a ficha ja esta guardada
      const aviso = avisar(env, {
        assunto: String(dados._subject || 'Nova ficha de associado - site ACATMAR'),
        campos, quando, cc: String(dados._cc || '')
      });
      if (ctx && ctx.waitUntil) ctx.waitUntil(aviso); else await aviso;

      return ajax ? json({ ok: true, protocolo: chave }, origin) : Response.redirect(destino, 303);
    }

    if (url.pathname === '/teste-aviso' && req.method === 'GET') {
      if ((url.searchParams.get('pin') || '') !== (env.PAINEL_PIN || '')) return json({ erro: 'pin' }, origin, 401);
      const r = await avisar(env, {
        assunto: 'Teste de aviso - site ACATMAR',
        campos: { 'Razão Social / Nome': 'Teste de aviso', 'Observações': 'Mensagem de teste do caminho de e-mail. Pode apagar.' },
        quando: new Date().toISOString(),
        cc: url.searchParams.get('cc') || ''
      });
      return json({ chave_brevo: !!env.BREVO_KEY, resultado: r }, origin);
    }

    if (url.pathname === '/fichas' && req.method === 'GET') {
      if ((url.searchParams.get('pin') || '') !== (env.PAINEL_PIN || '')) return json({ erro: 'pin' }, origin, 401);
      const nomes = [];
      let cursor;
      do {
        const r = await env.FORUM_APP.list({ prefix: 'f:', limit: 1000, cursor });
        for (const k of r.keys) nomes.push(k.name);
        cursor = r.list_complete ? null : r.cursor;
      } while (cursor);
      nomes.sort().reverse();
      const regs = [];
      for (const n of nomes) { const v = await env.FORUM_APP.get(n, 'json'); if (v) regs.push(Object.assign({ chave: n }, v)); }

      if (url.searchParams.get('csv')) {
        const colunas = [];
        for (const r of regs) for (const k of Object.keys(r.campos)) if (!colunas.includes(k)) colunas.push(k);
        const esc = x => String(x == null ? '' : x).replace(/[;\r\n]+/g, ' ').trim();
        const linhas = [['quando'].concat(colunas).join(';')].concat(
          regs.map(r => [esc(r.quando)].concat(colunas.map(c => esc(r.campos[c]))).join(';')));
        return new Response('\ufeff' + linhas.join('\n'), {
          headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="fichas-acatmar.csv"', ...cors(origin) } });
      }

      if (url.searchParams.get('html')) {
        const fmt = s => { try { return new Date(s).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }); } catch (e) { return s; } };
        const esc = x => String(x == null ? '' : x).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
        const corpo = regs.map(r => {
          const nome = r.campos['Razão Social / Nome'] || r.campos['Razao Social / Nome'] || r.campos['Company / Full name'] || '(sem nome)';
          const itens = Object.keys(r.campos).map(k => '<div class="l"><b>' + esc(k) + '</b><span>' + esc(r.campos[k]) + '</span></div>').join('');
          return '<details><summary><b>' + esc(nome) + '</b><i>' + esc(fmt(r.quando)) + '</i></summary>' + itens + '</details>';
        }).join('');
        const pin = encodeURIComponent(url.searchParams.get('pin') || '');
        const pagina = '<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">' +
          '<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">' +
          '<title>Fichas de associado - ACATMAR</title><style>' +
          ':root{color-scheme:light}body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:0;background:#f4f6f8;color:#0a2540}' +
          'header{background:#0a2540;color:#fff;padding:18px 20px}header h1{margin:0;font-size:1.1rem;letter-spacing:.04em;text-transform:uppercase}' +
          'header p{margin:.35rem 0 0;color:#9fd4e0;font-size:.9rem}main{padding:18px;max-width:900px;margin:0 auto}' +
          'a.csv{display:inline-block;margin-bottom:14px;background:#12a5b8;color:#fff;text-decoration:none;padding:.55rem 1rem;border-radius:999px;font-size:.9rem}' +
          'details{background:#fff;border:1px solid #e3e8ee;border-radius:12px;margin:0 0 10px;padding:.7rem 1rem}' +
          'summary{cursor:pointer;display:flex;justify-content:space-between;gap:1rem;align-items:baseline}summary i{color:#5a6e7a;font-style:normal;font-size:.85rem;white-space:nowrap}' +
          '.l{display:flex;gap:.8rem;padding:.35rem 0;border-top:1px solid #eef2f5;font-size:.93rem}.l b{flex:0 0 42%;color:#00727e;font-weight:600}' +
          '</style></head><body><header><h1>Fichas de associado</h1><p>' + regs.length + ' recebidas</p></header>' +
          '<main><a class="csv" href="/fichas?pin=' + pin + '&csv=1">Baixar planilha</a>' +
          (regs.length ? corpo : '<p>Nenhuma ficha registrada ainda.</p>') + '</main></body></html>';
        return new Response(pagina, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...cors(origin) } });
      }

      return json({ total: regs.length, lista: regs }, origin);
    }

    return json({ erro: 'rota' }, origin, 404);
  }
};
