import cc from './cc.js';
import dsh from './dsh.js';
import agy from './agy.js';
import codex from './codex.js';
import opencode from './opencode.js';

export const harnesses = { cc, dsh, agy, codex, opencode };
export const harnessIds = Object.keys(harnesses);

// Adapter features only. A runnable target still needs an enabled engine,
// a writable session and the usual authorization checks.
const common = [
  'session.list', 'session.create', 'session.resume',
  'history.tail', 'history.search', 'history.transcript', 'run.cancel',
];
const features = {
  cc: ['run.activity', 'model.select', 'model.effort', 'session.fork', 'dispatch.frontend'],
  dsh: ['run.activity'],
  agy: ['model.select', 'dispatch.frontend', 'desktop.read'],
  codex: ['run.activity', 'model.select', 'model.effort'],
  opencode: ['run.activity', 'model.select'],
};

export function harnessCapabilities(id, cfg = {}) {
  if (!Object.hasOwn(features, id)) return [];
  const caps = [...common, ...features[id]];
  if (id === 'dsh' && (cfg.dsh?.transport || 'acp') !== 'acp') {
    return caps.filter(c => c !== 'run.activity');
  }
  if (id === 'agy' && cfg.agy?.includeDesktop === false) {
    return caps.filter(c => c !== 'desktop.read');
  }
  return caps;
}

export function describeRelay(cfg) {
  return {
    id: 'yuan.relay',
    protocol: '0.1',
    engines: harnessIds.map(id => ({
      id,
      label: harnesses[id].label,
      enabled: Boolean(cfg[id]?.enabled),
      capabilities: harnessCapabilities(id, cfg),
    })),
  };
}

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
