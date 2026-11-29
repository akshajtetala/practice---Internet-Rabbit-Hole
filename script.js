const $ = id => document.getElementById(id);
const svg = d3.select('#svg');
const tip = $('tip');
const main = $('main');
const color = d3.scaleOrdinal(d3.schemeTableau10);
let sim = null;
let current = { topic: '', list: [] };

function domainOf(u) {
  try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return 'unknown'; }
}

function words(s) {
  return new Set((s || '').toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 2));
}

async function loadFile(f) {
  const data = JSON.parse(await f.text());
  const arr = Array.isArray(data) ? data : (data['Browser History'] || []);
  return arr
    .map(x => ({
      url: x.url || x.page_url,
      title: x.title || x.page_title || '',
      t: x.time_usec ? x.time_usec / 1000 : (x.visitTime || x.time || 0)
    }))
    .filter(x => x.url)
    .sort((a, b) => a.t - b.t);
}

// Builds nodes (pages) and directed edges (each navigation step)
function makeGraph(list, topic) {
  const nodes = new Map();
  const edges = new Map();
  let prev = null;
  if (topic) {
    nodes.set('__topic__', { id: '__topic__', label: topic, domain: 'topic', count: 0, isTopic: true });
    prev = '__topic__';
  }
  for (const s of list) {
    if (!nodes.has(s.url)) {
      nodes.set(s.url, { id: s.url, label: s.title || domainOf(s.url), url: s.url, domain: domainOf(s.url), count: 0 });
    }
    nodes.get(s.url).count++;
    if (prev && prev !== s.url) {
      const k = prev + '\u0000' + s.url;
      const e = edges.get(k);
      edges.set(k, { source: prev, target: s.url, n: (e ? e.n : 0) + 1 });
    }
    prev = s.url;
  }
  return { nodes: [...nodes.values()], links: [...edges.values()] };
}

function computeStats(list, g, topic) {
  const seen = new Set();
  let revisits = 0;
  for (const s of list) {
    if (seen.has(s.url)) revisits++;
    seen.add(s.url);
  }
  const out = new Map();
  g.links.forEach(l => out.set(l.source, (out.get(l.source) || 0) + 1));
  const deadEnds = g.nodes.filter(n => !n.isTopic && !out.get(n.id)).length;

  const base = topic || (list[0] ? (list[0].title || list[0].url) : '');
  const tw = words(base);
  let drift = 0;
  if (tw.size && list.length) {
    for (const s of list) {
      const ov = [...words(s.title + ' ' + s.url)].filter(w => tw.has(w)).length;
      drift += 1 - Math.min(1, ov / tw.size);
    }
    drift /= list.length;
  }

  const domains = {};
  list.forEach(s => { const d = domainOf(s.url); domains[d] = (domains[d] || 0) + 1; });
  const top = Object.entries(domains).sort((a, b) => b[1] - a[1]).slice(0, 3)
    .map(([d, c]) => `${d} (${c})`).join(', ');

  return { steps: list.length, unique: seen.size, revisits, deadEnds, drift: Math.round(drift * 100), top };
}

function render(g) {
  if (sim) sim.stop();
  svg.selectAll('*').remove();
  const w = svg.node().clientWidth, h = svg.node().clientHeight;

  svg.append('rect').attr('width', '100%').attr('height', '100%').attr('fill', '#111');
  svg.append('defs').append('marker')
    .attr('id', 'arr').attr('viewBox', '0 -5 10 10').attr('refX', 18)
    .attr('markerWidth', 6).attr('markerHeight', 6).attr('orient', 'auto')
    .append('path').attr('d', 'M0,-5L10,0L0,5').attr('fill', '#888');

  const zoomG = svg.append('g');
  svg.call(d3.zoom().scaleExtent([0.2, 4]).on('zoom', e => zoomG.attr('transform', e.transform)));

  const links = zoomG.append('g').selectAll('line').data(g.links).join('line')
    .attr('class', 'link').attr('marker-end', 'url(#arr)')
    .attr('stroke-width', d => Math.min(1 + d.n, 5));

  const nodes = zoomG.append('g').selectAll('g').data(g.nodes).join('g').attr('class', 'node')
    .call(d3.drag()
      .on('start', (e, d) => { if (!e.active) sim.alphaTarget(0.3).restart(); d.fx = d.x; d.fy = d.y; })
      .on('drag', (e, d) => { d.fx = e.x; d.fy = e.y; })
      .on('end', (e, d) => { if (!e.active) sim.alphaTarget(0); d.fx = null; d.fy = null; }));

  nodes.append('circle')
    .attr('r', d => d.isTopic ? 14 : 6 + Math.min(d.count, 6) * 2)
    .attr('fill', d => d.isTopic ? '#f5c542' : color(d.domain))
    .on('mousemove', (e, d) => {
      const r = main.getBoundingClientRect();
      tip.style.display = 'block';
      tip.style.left = (e.clientX - r.left + 14) + 'px';
      tip.style.top = (e.clientY - r.top) + 'px';
      tip.textContent = `${d.label}\n${d.url || ''}\nvisits: ${d.count}`;
    })
    .on('mouseleave', () => tip.style.display = 'none');

  nodes.append('text').attr('dx', 10).attr('dy', '.35em')
    .text(d => d.label.slice(0, 32));

  sim = d3.forceSimulation(g.nodes)
    .force('link', d3.forceLink(g.links).id(d => d.id).distance(80))
    .force('charge', d3.forceManyBody().strength(-180))
    .force('center', d3.forceCenter(w / 2, h / 2))
    .on('tick', () => {
      links.attr('x1', d => d.source.x).attr('y1', d => d.source.y)
           .attr('x2', d => d.target.x).attr('y2', d => d.target.y);
      nodes.attr('transform', d => `translate(${d.x},${d.y})`);
    });
}

function show(k) {
  const { topic, list } = current;
  const sub = list.slice(0, k);
  const g = makeGraph(sub, topic);
  const s = computeStats(sub, g, topic);
  $('stats').innerHTML = `
    <div>Steps: ${s.steps}</div>
    <div>Unique pages: ${s.unique}</div>
    <div>Loops (revisits): ${s.revisits}</div>
    <div>Dead ends: ${s.deadEnds}</div>
    <div>Drift from topic: ${s.drift}%</div>
    <div>Top domains: ${s.top || 'none'}</div>`;
  $('replayLabel').textContent = `Step ${k} of ${list.length}`;
  render(g);
}

async function build() {
  const topic = $('topic').value.trim();
  const f = $('file').files[0];
  let list;
  if (f) {
    list = await loadFile(f);
  } else {
    list = $('links').value.split('\n').map(s => s.trim()).filter(Boolean)
      .map((u, i) => ({ url: u, title: '', t: i }));
  }
  if (!list.length) { alert('No links found.'); return; }
  current = { topic, list };
  $('replay').max = list.length;
  $('replay').value = list.length;
  show(list.length);
}

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
}

$('build').onclick = build;
$('replay').oninput = e => show(+e.target.value);
$('exportSvg').onclick = () => {
  const s = new XMLSerializer().serializeToString(svg.node());
  download(new Blob([s], { type: 'image/svg+xml' }), 'rabbit-hole.svg');
};
$('exportJson').onclick = () => {
  const { topic, list } = current;
  const g = makeGraph(list, topic);
  const snap = { topic, stats: computeStats(list, g, topic), steps: list, graph: g };
  download(new Blob([JSON.stringify(snap, null, 2)], { type: 'application/json' }), 'rabbit-hole-snapshot.json');
};
