// 每个聊天对象的绑定状态，落盘到 data/state.json。
import fs from 'node:fs';
import { STATE_PATH } from './config.js';

let state = { peers: {} };

export function loadState() {
  try {
    if (fs.existsSync(STATE_PATH)) state = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
  } catch (e) {
    console.warn('[state] 读取失败，从空状态开始：', e.message);
  }
  if (!state.peers) state.peers = {};
  return state;
}

export function saveState() {
  try {
    fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2), 'utf8');
  } catch (e) {
    console.warn('[state] 写入失败：', e.message);
  }
}

export function peer(peerId) {
  if (!state.peers[peerId]) state.peers[peerId] = {};
  return state.peers[peerId];
}

export function getState() {
  return state;
}
