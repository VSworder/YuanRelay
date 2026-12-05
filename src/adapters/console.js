// 本地控制台适配器：不开 QQ 也能测全部指令。
import readline from 'node:readline';

export function startConsole({ router, log }) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: false });
  const send = (t) => {
    process.stdout.write('\n' + t + '\n\n> ');
  };
  process.stdout.write('接线员 · 控制台模式（/help 看指令，Ctrl+C 退出）\n> ');
  rl.on('line', async (line) => {
    try {
      await router.handle('console', line, send);
    } catch (e) {
      log('[console] 异常', e?.stack || String(e));
      process.stdout.write(`\n⚠ ${e.message || e}\n> `);
    }
  });
  rl.on('close', () => {
    process.stdout.write('\n');
  });
}
