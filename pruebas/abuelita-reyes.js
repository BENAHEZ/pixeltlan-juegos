// Prueba automática de la "noche de Reyes" de ¡Que no te cache la abuelita! (solo /prueba-abuelita/).
// Uso:  node pruebas/abuelita-reyes.js [carpeta-de-capturas]
// Necesita Playwright con Chromium. Sirve el repo en un puerto local y usa un reloj falso
// (page.clock) para que cada partida sea exactamente igual cada vez que se corre.
//
// Comprueba:
//  a) Un día normal, /prueba-abuelita/ se juega y se ve EXACTAMENTE igual que /abuelita/ (la publicada):
//     mismo recorrido de la partida cuadro por cuadro y mismas capturas, pixel por pixel.
//  b) El 5 y 6 ene 2027 (hora de México) o con ?reyes=1 se activan la luz y las sombras de los Reyes,
//     el regalo de +15 min y el muñequito; el 4 y el 7 ene, en 2028 o fuera de /prueba-abuelita/, no.
//  c) Ningún error en la consola.
//  d) Jugadores automáticos (cuidadoso, arriesgado, perfecto, ignora a los Reyes): sigue siendo ganable.
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const { chromium } = require('playwright');

const RAIZ = path.join(__dirname, '..');
const CAPTURAS = process.argv[2] || path.join(RAIZ, 'pruebas', 'capturas');
fs.mkdirSync(CAPTURAS, { recursive: true });
const VISTA = { width: 390, height: 844 };
const V320 = { width: 320, height: 568 };   // celular chico
const CHICA = { width: 108, height: 192 };   // para las partidas sin captura (la lógica no depende del tamaño y corre más rápido)
// corre tareas de a 3 al mismo tiempo
async function enParalelo(tareas, n = 3) {
  const res = new Array(tareas.length); let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < tareas.length) { const k = i++; res[k] = await tareas[k](); } }));
  return res;
}
const T0 = 6000;   // ms del reloj falso en que arranca cada partida (igual en todas las páginas)

// ---------- servidor local ----------
// /otra-ruta/ sirve el mismo archivo de prueba para comprobar que ?reyes=1 no funciona fuera de /prueba-abuelita/.
const servidor = http.createServer((req, res) => {
  let u = decodeURIComponent(req.url.split('?')[0]);
  if (u.startsWith('/otra-ruta/')) u = u.replace('/otra-ruta/', '/prueba-abuelita/');
  let f = path.join(RAIZ, u);
  if (!f.startsWith(RAIZ)) { res.writeHead(403); return res.end(); }
  if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
  if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': f.endsWith('.html') ? 'text/html; charset=utf-8' : 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});

const errores = [];
const fallas = [];
function revisa(ok, que) { console.log(`${ok ? 'OK   ' : 'FALLA'} ${que}`); if (!ok) fallas.push(que); }
const hash = s => crypto.createHash('sha1').update(s).digest('hex').slice(0, 12);

// Fecha y hora de México (UTC-6, sin horario de verano) -> instante real
const mx = (fecha, hora = '20:00') => new Date(`${fecha}T${hora}:00-06:00`);

let navegador, base;
async function abrir(ruta, cuando, vista = VISTA) {
  const ctx = await navegador.newContext({ viewport: vista, acceptDownloads: true });
  const p = await ctx.newPage();
  await p.route(/cloudflareinsights\.com/, r => r.fulfill({ body: '', contentType: 'text/javascript' }));   // sin conteo real
  p.on('console', m => { if (m.type() === 'error') errores.push(`${ruta}: ${m.text()}`); });
  p.on('pageerror', e => errores.push(`${ruta}: ${e.message}`));
  // el reloj falso no corre solo: solo avanza cuando la prueba lo pide (si no, las partidas no se repiten igual)
  await p.clock.install({ time: new Date(cuando.getTime() - 1000) });
  await p.clock.pauseAt(cuando);
  await p.goto(base + ruta);
  for (let i = 0; i < 2000; i++) {   // espera a que se dibuje la sala (las imágenes cargan en tiempo real)
    if (await p.evaluate(() => window.__abuelita && window.__abuelita.estado().estado === 'intro')) break;
    await p.clock.runFor(16); await p.waitForTimeout(5);
  }
  const ahora = await p.evaluate(() => performance.now());
  if (ahora > T0) throw new Error('tardó demasiado en cargar: ' + ruta);
  await p.clock.runFor(Math.round(T0 - ahora));
  p.ctx = ctx;
  return p;
}

// ---------- jugadores automáticos (corren dentro de la página, un cuadro tras otro) ----------
// Reacción humana de 0.30 s. "cuidadoso" suelta en cuanto oye algo; "arriesgado" aguanta parte del aviso
// y sigue jugando con la puerta entreabierta hasta oír los pasitos; "perfecto" suelta en el último cuadro posible;
// "ignoraReyes" juega como arriesgado pero nunca se hace el dormido con los Reyes.
function instalarJugador(estilo) {
  const REAC = .30;
  const A = window.__abuelita;
  let abajo = false, libre = 0, ultimo = performance.now();
  window.__traza = [];
  const ev = (tipo) => dispatchEvent(new PointerEvent(tipo, { pointerId: 1, clientX: 195, clientY: 420, bubbles: true, cancelable: true }));
  function decide(e, r, dt) {
    const v = e.visita, R = r && r.ev;
    if (R) {
      if (estilo === 'ignoraReyes') return true;
      if (estilo === 'perfecto') return R.fase === 'aviso' || R.t < .2;
      if (estilo === 'arriesgado') return R.fase === 'aviso' && R.t < .6;
      return R.fase === 'aviso' && R.t < REAC;   // cuidadoso
    }
    if (!v) { libre += dt; return estilo === 'perfecto' || libre >= .2; }
    libre = 0;
    if (v.fase === 'regaño') return true;
    if (v.fase === 'cierra') return estilo !== 'cuidadoso';
    if (v.fase === 'mira') return false;
    if (v.fase === 'finge') {
      if (estilo === 'cuidadoso') return false;
      return v.t < v.espera - (estilo === 'perfecto' ? .06 : .15);
    }
    // aviso
    if (estilo === 'cuidadoso') return v.t < REAC;
    if (estilo === 'perfecto') return v.t < v.aviso - .04;
    return v.t < Math.max(REAC, v.aviso * .6);   // ignoraReyes y arriesgado
  }
  function cuadro(t) {
    const dt = Math.max(0, (t - ultimo) / 1000); ultimo = t;
    const e = A.estado(), r = A.reyes ? A.reyes() : null;
    if (e.estado === 'intro') { ev('pointerdown'); abajo = true; }
    else if (e.estado === 'jugando') {
      window.__traza.push([e.reloj.toFixed(4), e.puntos.toFixed(4), e.vidas, e.racha.toFixed(4), e.turbo.toFixed(4), JSON.stringify(e.visita)].join('|'));
      const quiero = decide(e, r, dt);
      if (quiero && !abajo) { ev('pointerdown'); abajo = true; }
      else if (!quiero && abajo) { ev('pointerup'); abajo = false; }
    }
    if (e.estado !== 'fin') requestAnimationFrame(cuadro);
    else window.__final = { minutos: Math.floor(e.puntos), vidas: e.vidas, reyes: r };
  }
  requestAnimationFrame(cuadro);
}

async function jugar(p, estilo, capturas = {}) {
  await p.evaluate(instalarJugador, estilo);
  const marcas = Object.keys(capturas).map(Number).sort((a, b) => a - b);
  let t = 0;
  for (const m of marcas) { await p.clock.runFor(m - t); t = m; await p.screenshot({ path: capturas[m] }); }
  for (let i = 0; i < 40; i++) {
    if (await p.evaluate(() => !!window.__final)) break;
    await p.clock.runFor(5000);
  }
  const fin = await p.evaluate(() => window.__final);
  const traza = await p.evaluate(() => window.__traza.join('\n'));
  return { ...fin, traza };
}
async function avanzarHasta(p, cond, max = 120000) {
  for (let t = 0; t < max; t += 32) { if (await p.evaluate(cond)) return true; await p.clock.runFor(32); }
  return false;
}

(async () => {
  await new Promise(ok => servidor.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${servidor.address().port}`;
  navegador = await chromium.launch();
  const estilos = ['cuidadoso', 'arriesgado', 'perfecto', 'ignoraReyes'];

  // ===== a) día normal: la prueba es idéntica a la publicada =====
  console.log('\n== a) Día normal: /prueba-abuelita/ contra /abuelita/ (publicada) ==');
  const diasNormales = ['2026-12-16', '2026-12-24', '2027-01-04', '2027-01-07'];
  const combos = [];
  for (const dia of diasNormales) for (const estilo of ['arriesgado', 'cuidadoso']) combos.push([dia, estilo]);
  const tareasA = [];
  for (const [dia, estilo] of combos) for (const ruta of ['/abuelita/', '/prueba-abuelita/']) tareasA.push(async () => {
    const conCaptura = dia === diasNormales[0] && estilo === 'arriesgado';
    const p = await abrir(ruta, mx(dia, '23:30'), conCaptura ? VISTA : CHICA);
    const n = ruta.replace(/\//g, '');
    const caps = conCaptura
      ? { 0: path.join(CAPTURAS, `normal-intro-${n}.png`), 20000: path.join(CAPTURAS, `normal-20s-${n}.png`), 61000: path.join(CAPTURAS, `normal-61s-${n}.png`), 99000: path.join(CAPTURAS, `normal-fin-${n}.png`) }
      : {};
    const r = await jugar(p, estilo, caps);
    if (ruta === '/prueba-abuelita/') r.reyes = await p.evaluate(() => window.__abuelita.reyes().activo);
    await p.ctx.close();
    return r;
  });
  const resA = await enParalelo(tareasA);
  for (let k = 0; k < combos.length; k++) {
    {
      const [dia, estilo] = combos[k];
      const a = resA[2 * k], b = resA[2 * k + 1];
      revisa(a.traza === b.traza && a.traza.length > 1000, `${dia} 23:30 (${estilo}): misma partida cuadro por cuadro (${a.traza.split('\n').length} cuadros, huella ${hash(a.traza)} = ${hash(b.traza)}), ${a.minutos} min y ${a.vidas} vidas en las dos`);
      revisa(b.reyes === false, `${dia}: no es noche de Reyes`);
    }
  }
  for (const q of ['intro', '20s', '61s', 'fin']) {
    const x = fs.readFileSync(path.join(CAPTURAS, `normal-${q}-abuelita.png`)), y = fs.readFileSync(path.join(CAPTURAS, `normal-${q}-prueba-abuelita.png`));
    revisa(x.equals(y), `captura "${q}" de un día normal idéntica pixel por pixel a la publicada`);
  }

  // ===== b) cuándo se activa =====
  console.log('\n== b) Cuándo se activa la noche de Reyes ==');
  const casos = [
    ['/prueba-abuelita/', mx('2027-01-04', '23:59'), false, '4 ene 23:59 (México)'],
    ['/prueba-abuelita/', mx('2027-01-05', '00:01'), true, '5 ene 00:01 (México)'],
    ['/prueba-abuelita/', mx('2027-01-06', '23:59'), true, '6 ene 23:59 (México)'],
    ['/prueba-abuelita/', mx('2027-01-07', '00:01'), false, '7 ene 00:01 (México)'],
    ['/prueba-abuelita/', mx('2028-01-05', '20:00'), false, '5 ene 2028 (no se repite sola)'],
    ['/prueba-abuelita/?reyes=1', mx('2026-12-16', '20:00'), true, '?reyes=1 en /prueba-abuelita/'],
    ['/otra-ruta/?reyes=1', mx('2026-12-16', '20:00'), false, '?reyes=1 fuera de /prueba-abuelita/ no hace nada'],
  ];
  for (const [ruta, cuando, espera, que] of casos) {
    const p = await abrir(ruta, cuando);
    const r = await p.evaluate(() => window.__abuelita.reyes());
    revisa(r.activo === espera, `${que}: ${espera ? 'se activa' : 'no se activa'}`);
    await p.ctx.close();
  }

  // ===== b) lo que se ve y pasa con ?reyes=1 =====
  console.log('\n== b) Con ?reyes=1: luz y sombras, +15 min, rosca y muñequito ==');
  for (const [vista, suf] of [[VISTA, '-390'], [V320, '-320']]) {   // a 390 px y a 320 px (celular chico)
    console.log(`  -- a ${vista.width}x${vista.height}`);
    const p = await abrir('/prueba-abuelita/?reyes=1', mx('2026-12-16'), vista);
    await p.screenshot({ path: path.join(CAPTURAS, `reyes-1-inicio${suf}.png`) });
    {   // la rosca (cubierta y mesa: x 913-1067, y 1609-1683 del dibujo) no queda detrás del botón de sonido
      const c = await p.locator('#lienzo').boundingBox(), b = await p.locator('#sonido').boundingBox(), k = c.width / 1080;
      const r = { x0: c.x + 913 * k, x1: c.x + 1067 * k, y0: c.y + 1609 * k, y1: c.y + 1683 * k };
      const choca = !(r.x1 < b.x || r.x0 > b.x + b.width || r.y1 < b.y || r.y0 > b.y + b.height);
      revisa(!choca, `a ${vista.width} px la rosca no queda detrás del botón de sonido`);
    }
    await p.evaluate(instalarJugador, 'perfecto');
    revisa(await avanzarHasta(p, () => { const r = window.__abuelita.reyes(); return r.ev && r.ev.fase === 'aviso' && r.ev.t > .45; }), 'suenan las campanitas y sale el destello dorado (aviso)');
    await p.screenshot({ path: path.join(CAPTURAS, `reyes-2-aviso${suf}.png`) });
    const antes = await p.evaluate(() => ({ puntos: window.__abuelita.estado().puntos, vidas: window.__abuelita.estado().vidas }));
    revisa(await avanzarHasta(p, () => { const r = window.__abuelita.reyes(); return r.ev && r.ev.fase === 'pasan' && r.ev.t > .7; }), 'cruzan la luz y las sombras de las tres coronas');
    await p.screenshot({ path: path.join(CAPTURAS, `reyes-3-pasan-luz-y-sombras${suf}.png`) });
    // que de verdad se vea la luz dorada: comparar el color de la pared contra el cuadro sin Reyes
    const dorado = await p.evaluate(() => { const c = document.getElementById('lienzo'), d = c.getContext('2d').getImageData(0, Math.round(c.height * .3), c.width, 4).data; let r = 0, b = 0; for (let i = 0; i < d.length; i += 4) { r += d[i]; b += d[i + 2]; } return r / b; });
    revisa(await avanzarHasta(p, () => { const r = window.__abuelita.reyes(); return !r.ev && r.regalos === 1; }), 'Yona "dormido": los Reyes le dejan un regalo');
    const desp = await p.evaluate(() => ({ puntos: window.__abuelita.estado().puntos, vidas: window.__abuelita.estado().vidas }));
    revisa(desp.puntos - antes.puntos >= 15 && desp.puntos - antes.puntos < 16.5, `regalo de +15 min (${antes.puntos.toFixed(1)} → ${desp.puntos.toFixed(1)})`);
    revisa(desp.vidas === antes.vidas, 'no se pierde ninguna vida mientras pasan');
    await p.clock.runFor(300);
    await p.screenshot({ path: path.join(CAPTURAS, `reyes-4-regalo${suf}.png`) });
    revisa(dorado > 1.0, `la pared se pinta de luz dorada mientras pasan (rojo/azul = ${dorado.toFixed(2)})`);
    revisa(await avanzarHasta(p, () => window.__abuelita.estado().turbo > 3), 'la rosca reemplaza a la olla (turbo x2)');
    await p.screenshot({ path: path.join(CAPTURAS, `reyes-5-rosca${suf}.png`) });
    await avanzarHasta(p, () => !!window.__final, 120000);
    await p.clock.runFor(1500);
    const fin = await p.evaluate(() => window.__final);
    await p.screenshot({ path: path.join(CAPTURAS, `reyes-6-final${suf}.png`) });
    revisa(fin.reyes.regalos === 2, `pasan 2 veces por noche y el jugador perfecto junta 2 regalos (${fin.reyes.regalos})`);
    const est = fin.minutos >= 200 ? 3 : fin.minutos >= 160 ? 2 : fin.minutos >= 110 ? 1 : 0;
    revisa(est < 3 || /muñequito/.test(fin.reyes.texto), `con ★★★ sale el muñequito (${fin.minutos} min, ${est} estrellas)`);
    revisa(/Noche de Reyes \(Noche \d+\)/.test(fin.reyes.texto) && /🎁🎁/.test(fin.reyes.texto), 'el texto para compartir dice "Noche de Reyes" y lleva los 🎁');
    console.log('     Texto para compartir:\n     ' + fin.reyes.texto.replace(/\n/g, '\n     '));
    // la tarjeta: sin "compartir" del celular se descarga la imagen
    const descarga = p.waitForEvent('download', { timeout: 5000 }).catch(() => null);
    const caja = await p.locator('#lienzo').boundingBox();
    await p.mouse.click(caja.x + caja.width / 2, caja.y + 1325 * caja.height / 1920);
    const d = await descarga;
    if (d) { await d.saveAs(path.join(CAPTURAS, `reyes-7-tarjeta${suf}.png`)); revisa(true, 'la tarjeta para compartir se genera (borde dorado y "Noche de Reyes")'); }
    else revisa(false, 'la tarjeta para compartir se genera');
    await p.ctx.close();
  }
  {   // quien sigue jugando cuando pasan: se siguen de largo, sin perder vida
    const p = await abrir('/prueba-abuelita/?reyes=1', mx('2026-12-16'));
    await p.evaluate(instalarJugador, 'ignoraReyes');
    await avanzarHasta(p, () => { const r = window.__abuelita.reyes(); return r.ev && r.ev.fase === 'pasan' && r.ev.t > .7; });
    const v0 = await p.evaluate(() => window.__abuelita.estado().vidas);
    await p.screenshot({ path: path.join(CAPTURAS, 'reyes-8-hazte-el-dormido.png') });
    await avanzarHasta(p, () => !window.__abuelita.reyes().ev);
    await p.clock.runFor(200);
    const r = await p.evaluate(() => ({ ...window.__abuelita.reyes(), vidas: window.__abuelita.estado().vidas }));
    revisa(r.regalos === 0 && r.vidas === v0, 'si sigues jugando: "se siguieron de largo", sin regalo y sin perder vida');
    await p.screenshot({ path: path.join(CAPTURAS, 'reyes-9-de-largo.png') });
    await p.ctx.close();
  }
  {   // el muñequito en la pantalla final (si el jugador perfecto saca ★★★ algún día de prueba)
    for (const dia of ['2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20', '2027-01-05']) {
      const p = await abrir('/prueba-abuelita/?reyes=1', mx(dia));
      const r = await jugar(p, 'perfecto');
      if (r.minutos >= 200) {
        await p.clock.runFor(1500);
        await p.screenshot({ path: path.join(CAPTURAS, 'reyes-10-munequito.png') });
        revisa(/muñequito/.test(r.reyes.texto), `★★★ el ${dia} (${r.minutos} min): "¡Te salió el muñequito!"`);
        await p.ctx.close(); break;
      }
      await p.ctx.close();
    }
  }

  // ===== d) jugadores automáticos: sigue siendo ganable =====
  console.log('\n== d) Jugadores automáticos (minutos por partida; ★ 110 · ★★ 160 · ★★★ 200) ==');
  const dias = ['2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21', '2027-01-05', '2027-01-06'];
  const tabla = {};
  for (const estilo of estilos) {
    for (const modo of ['normal', 'reyes']) {
      const lista = dias.filter(dia => !(modo === 'normal' && dia.startsWith('2027-01-0')));   // esos días ya son de Reyes
      const fila = await enParalelo(lista.map(dia => async () => {
        const p = await abrir('/prueba-abuelita/' + (modo === 'reyes' && !dia.startsWith('2027-01-0') ? '?reyes=1' : ''), mx(dia), CHICA);
        const r = await jugar(p, estilo);
        await p.ctx.close();
        return { dia, min: r.minutos, vidas: r.vidas, regalos: r.reyes && r.reyes.regalos };
      }));
      tabla[`${estilo} ${modo}`] = fila;
      const mins = fila.map(f => f.min);
      console.log(`  ${(estilo + ' / ' + modo).padEnd(26)} min ${Math.min(...mins)}–${Math.max(...mins)} (prom. ${Math.round(mins.reduce((a, b) => a + b) / mins.length)}) · castigado ${fila.filter(f => f.vidas <= 0).length}/${fila.length}` + (modo === 'reyes' ? ` · regalos ${fila.map(f => f.regalos).join(',')}` : ''));
    }
  }
  fs.writeFileSync(path.join(CAPTURAS, 'jugadores-automaticos.json'), JSON.stringify(tabla, null, 1));
  const prom = k => { const m = tabla[k].map(f => f.min); return m.reduce((a, b) => a + b) / m.length; };
  revisa(prom('perfecto reyes') >= 200, `el perfecto llega a ★★★ en promedio con Reyes (${Math.round(prom('perfecto reyes'))} min)`);
  revisa(prom('cuidadoso reyes') >= 110 && prom('cuidadoso reyes') < 200, `el cuidadoso queda entre ★ y ★★ con Reyes (${Math.round(prom('cuidadoso reyes'))} min)`);
  revisa(tabla['cuidadoso reyes'].every(f => f.min < 200), 'el ★★★ no sale regalado al jugador cuidadoso');
  revisa(Math.abs(prom('arriesgado reyes') - prom('arriesgado normal')) <= 35, `los Reyes no desbalancean (arriesgado: ${Math.round(prom('arriesgado normal'))} normal → ${Math.round(prom('arriesgado reyes'))} Reyes)`);

  // ===== celular lento: carga con el procesador 6 veces más lento y dos cambios de tamaño =====
  console.log('\n== Celular lento (procesador 6x) con ?reyes=1 ==');
  {
    const ctx = await navegador.newContext({ viewport: VISTA });
    const p = await ctx.newPage();
    await p.route(/cloudflareinsights\.com/, r => r.fulfill({ body: '', contentType: 'text/javascript' }));
    p.on('console', m => { if (m.type() === 'error') errores.push('lento: ' + m.text()); });
    p.on('pageerror', e => errores.push('lento: ' + e.message));
    const cdp = await ctx.newCDPSession(p); await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
    const t0 = Date.now();
    await p.goto(base + '/prueba-abuelita/?reyes=1');
    await p.waitForFunction(() => window.__abuelita.estado().estado === 'intro', null, { timeout: 30000 });
    const carga = Date.now() - t0;
    await p.setViewportSize({ width: 360, height: 780 }); await p.waitForTimeout(120); await p.setViewportSize(VISTA);
    const ok = await p.waitForFunction(() => window.__abuelita.estado().estado === 'intro', null, { timeout: 30000 }).then(() => true).catch(() => false);
    revisa(ok, `no se queda en "Cargando la sala…" (carga en ${(carga / 1000).toFixed(1)} s con 6x más lento, y tras dos cambios de tamaño)`);
    await ctx.close();
  }

  // ===== c) consola =====
  console.log('\n== c) Consola ==');
  revisa(errores.length === 0, `sin errores en la consola${errores.length ? ':\n  ' + errores.slice(0, 10).join('\n  ') : ''}`);

  await navegador.close(); servidor.close();
  console.log(`\n${fallas.length ? 'FALLARON ' + fallas.length + ' revisiones' : 'TODO BIEN'} · capturas en ${CAPTURAS}`);
  process.exit(fallas.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
