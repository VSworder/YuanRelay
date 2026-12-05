// 同一会话不能并行 resume：按 key 串行排队。
const chains = new Map();

export function busy(key) {
  const c = chains.get(key);
  return !!(c && c.depth > 0);
}

/**
 * @returns {Promise} 排队执行；超过 max 深度则抛 code=queue-full
 */
export function enqueue(key, fn, max = 3) {
  let c = chains.get(key);
  if (!c) {
    c = { depth: 0, tail: Promise.resolve() };
    chains.set(key, c);
  }
  if (c.depth >= max) {
    const e = new Error('queue-full');
    e.code = 'queue-full';
    return Promise.reject(e);
  }
  c.depth++;
  const run = c.tail.then(fn);
  c.tail = run.then(
    () => {},
    () => {},
  );
  const done = () => {
    c.depth--;
    if (c.depth === 0 && chains.get(key) === c) chains.delete(key);
  };
  run.then(done, done);
  return run;
}
