// 휴대폰이 접속할 주소 찾기와 외부 접속용 터널.
import { spawn } from 'node:child_process';
import os from 'node:os';

const VIRTUAL = /vEthernet|WSL|docker|br-|veth|virbr|VirtualBox|VMware|Hyper-V/i;
const isTailnet = (ip) => {
  const [a, b] = ip.split('.').map(Number);
  return a === 100 && b >= 64 && b < 128;
};

export function addresses(port, tunnel) {
  const list = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces()))
    for (const a of addrs)
      if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.'))
        list.push({ url: `http://${a.address}:${port}`, kind: isTailnet(a.address) ? 'tailscale' : VIRTUAL.test(name) ? 'virtual' : 'wifi' });
  const label = { tunnel: '어디서나 (터널)', wifi: '같은 와이파이', tailscale: '어디서나 (Tailscale)', virtual: '가상 네트워크' };
  if (tunnel) list.push({ url: tunnel, kind: 'tunnel' });
  const order = ['tunnel', 'wifi', 'tailscale', 'virtual'];
  return list.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind)).map((x) => ({ ...x, label: label[x.kind] }));
}

/** cloudflared 임시 터널. 설치돼 있을 때만 쓸 수 있고, 프로그램이 꺼지면 주소도 사라진다. */
export function openTunnel(port) {
  return new Promise((resolve, reject) => {
    const p = spawn('cloudflared', ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], { stdio: ['ignore', 'ignore', 'pipe'] });
    const timer = setTimeout(() => reject(new Error('터널 주소를 30초 안에 받지 못했습니다.')), 30_000);
    p.on('error', (e) => {
      clearTimeout(timer);
      reject(new Error(e.code === 'ENOENT' ? 'cloudflared가 설치돼 있지 않습니다. README의 "밖에서 접속하기"를 보세요.' : e.message));
    });
    p.on('exit', () => {
      clearTimeout(timer);
      reject(new Error('cloudflared가 종료됐습니다.'));
    });
    let buf = '';
    p.stderr.on('data', (d) => {
      buf = (buf + d).slice(-20_000);
      const m = buf.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
      if (m) {
        clearTimeout(timer);
        resolve({ url: m[0], close: () => p.kill() });
      }
    });
  });
}
