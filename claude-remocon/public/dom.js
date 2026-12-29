// 화면 요소를 만드는 작은 도구. 받은 글은 항상 글자로만 넣고 HTML로 해석하지 않는다.
export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false));
  return el;
}

const PATHS = {
  gear: 'M4 7h9m5 0h2M4 17h2m5 0h9M13 7a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0M6 17a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0',
  back: 'M15 5l-7 7 7 7', up: 'M12 19V6m-6 6l6-6 6 6', down: 'M12 5v13m-6-6l6 6 6-6', x: 'M6 6l12 12M18 6L6 18',
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z', file: 'M7 3h7l5 5v13H7zM14 3v5h5', next: 'M9 5l7 7-7 7', trash: 'M5 7h14M10 7V4.5h4V7M7 7l1 12.5h8L17 7',
};
export function icon(name) {
  const NS = 'http://www.w3.org/2000/svg';
  const s = document.createElementNS(NS, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.9, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) s.setAttribute(k, v);
  const p = document.createElementNS(NS, 'path');
  p.setAttribute('d', PATHS[name]);
  s.append(p);
  return s;
}

/** Claude 답변용 간단 마크다운. */
export function markdown(src) {
  const out = h('div', { class: 'md' });
  const lines = String(src).replace(/\r/g, '').split('\n');
  const list = /^\s*(?:([-*+])|(\d+)[.)])\s+(.*)$/;
  const row = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  for (let i = 0; i < lines.length; ) {
    const l = lines[i];
    if (!l.trim()) { i++; continue; }
    if (/^\s*```/.test(l)) {
      const code = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) code.push(lines[i]);
      i++;
      out.append(h('pre', {}, code.join('\n')));
    } else if (/^#{1,6}\s/.test(l)) {
      out.append(h(l.startsWith('# ') || l.startsWith('## ') ? 'h2' : 'h3', {}, inline(l.replace(/^#+\s+/, ''))));
      i++;
    } else if (l.includes('|') && /^\s*\|?[\s:|-]*-[\s:|-]*$/.test(lines[i + 1] || '') && lines[i + 1].includes('|')) {
      const head = row(l);
      const body = [];
      for (i += 2; i < lines.length && lines[i].includes('|'); i++) body.push(row(lines[i]));
      out.append(h('div', { class: 'scroll' }, h('table', {}, h('thead', {}, h('tr', {}, head.map((c) => h('th', {}, inline(c))))), h('tbody', {}, body.map((r) => h('tr', {}, r.map((c) => h('td', {}, inline(c)))))))));
    } else if (list.test(l)) {
      const el = h(l.match(list)[2] ? 'ol' : 'ul');
      for (; i < lines.length && lines[i].trim(); i++) {
        const m = lines[i].match(list);
        if (m) el.append(h('li', {}, inline(m[3])));
        else el.lastChild.append(' ', ...inline(lines[i].trim()));
      }
      out.append(el);
    } else if (/^\s*>/.test(l)) {
      const q = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) q.push(lines[i].replace(/^\s*>\s?/, ''));
      out.append(h('blockquote', {}, inline(q.join('\n'))));
    } else if (/^\s*([-*_])\1{2,}\s*$/.test(l)) i++;
    else {
      const p = [l];
      for (i++; i < lines.length && lines[i].trim() && !/^\s*(```|#{1,6}\s|>)/.test(lines[i]) && !list.test(lines[i]); i++) p.push(lines[i]);
      const el = h('p');
      p.forEach((t, n) => el.append(...(n ? [h('br')] : []), ...inline(t)));
      out.append(el);
    }
  }
  return out;
}
function inline(t) {
  const out = [];
  const re = /`([^`]+)`|\*\*(.+?)\*\*|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;
  let at = 0;
  for (const m of t.matchAll(re)) {
    if (m.index > at) out.push(t.slice(at, m.index));
    if (m[1]) out.push(h('code', {}, m[1]));
    else if (m[2]) out.push(h('strong', {}, m[2]));
    else out.push(h('a', { href: m[4], target: '_blank', rel: 'noopener noreferrer' }, m[3]));
    at = m.index + m[0].length;
  }
  if (at < t.length) out.push(t.slice(at));
  return out;
}
