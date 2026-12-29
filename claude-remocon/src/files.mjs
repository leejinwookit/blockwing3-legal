// 허용한 작업 폴더 안쪽만 보여주는 파일 접근.
import fs from 'node:fs';
import path from 'node:path';

const fail = (status, msg) => Object.assign(new Error(msg), { status });
const HIDE = new Set(['node_modules', '$RECYCLE.BIN', 'System Volume Information']);

export const inside = (root, p) => {
  const r = path.relative(root, p);
  return r === '' || (!r.startsWith('..' + path.sep) && r !== '..' && !path.isAbsolute(r));
};

export class Files {
  constructor(config) {
    this.config = config;
  }
  roots() {
    return this.config.data.folders.map((p) => ({ name: path.basename(p) || p, path: p }));
  }
  /** 심볼릭 링크까지 풀어서 허용 폴더 안인지 확인한 실제 경로. */
  resolve(p) {
    if (typeof p !== 'string' || !path.isAbsolute(p)) throw fail(400, '폴더 경로가 올바르지 않습니다.');
    let real;
    try {
      real = fs.realpathSync(p);
    } catch {
      throw fail(404, '파일이나 폴더가 없습니다.');
    }
    const ok = this.config.data.folders.some((f) => {
      try {
        return inside(fs.realpathSync(f), real);
      } catch {
        return false;
      }
    });
    if (!ok) throw fail(403, '허용하지 않은 폴더입니다. PC에서 "folder" 명령으로 추가할 수 있습니다.');
    return real;
  }
  folder(p) {
    const real = this.resolve(p);
    if (!fs.statSync(real).isDirectory()) throw fail(400, '폴더가 아닙니다.');
    return real;
  }
  list(p) {
    const real = this.folder(p);
    const items = [];
    for (const e of fs.readdirSync(real, { withFileTypes: true })) {
      if (e.name.startsWith('.') || HIDE.has(e.name)) continue;
      if (e.isDirectory() || e.isFile()) items.push({ name: e.name, path: path.join(real, e.name), dir: e.isDirectory() });
    }
    items.sort((a, b) => b.dir - a.dir || a.name.localeCompare(b.name, 'ko'));
    const parent = path.dirname(real);
    let up = null;
    try {
      up = parent !== real ? this.resolve(parent) : null;
    } catch {
      // 허용 폴더의 맨 위
    }
    return { path: real, up, items: items.slice(0, 500), more: Math.max(0, items.length - 500) };
  }
  mkdir(p, name) {
    const real = this.folder(p);
    name = String(name || '').trim();
    if (!name || name.startsWith('.') || /[\\/:*?"<>|\0]/.test(name)) throw fail(400, '폴더 이름에 쓸 수 없는 글자가 있습니다.');
    const made = path.join(real, name);
    fs.mkdirSync(made, { recursive: true });
    return made;
  }
  read(p) {
    const real = this.resolve(p);
    const st = fs.statSync(real);
    if (!st.isFile()) throw fail(400, '파일이 아닙니다.');
    if (st.size > 1_000_000) throw fail(413, '1MB가 넘는 파일은 PC에서 여세요.');
    const buf = fs.readFileSync(real);
    if (buf.includes(0)) return { path: real, binary: true };
    return { path: real, text: buf.toString('utf8') };
  }
}
