import cc from './cc.js';
import dsh from './dsh.js';
import agy from './agy.js';
import codex from './codex.js';
import opencode from './opencode.js';

export const harnesses = { cc, dsh, agy, codex, opencode };
export const harnessIds = Object.keys(harnesses);

export const aliases = {
  cc: 'cc',
  claude: 'cc',
  claudecode: 'cc',
  dsh: 'dsh',
  deepseek: 'dsh',
  agy: 'agy',
  antigravity: 'agy',
  codex: 'codex',
  openai: 'codex',
  opencode: 'opencode',
  oc: 'opencode',
};
