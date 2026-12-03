import {mkdir, open, readFile, rename, rm} from 'node:fs/promises';
import {dirname} from 'node:path';
import {randomUUID} from 'node:crypto';

export const HOUR = 60 * 60 * 1000;
export const DAY = 24 * HOUR;

// One API service owns this volume. A call reserves and persists its slot before
// contacting the provider. Restarts and provider errors cannot reset the budget.
export function makeQuota(file, hourlyLimit, dailyLimit, now) {
  const view = (events, time) => ({
    hourlyLimit, dailyLimit,
    hourlyRemaining:Math.max(0, hourlyLimit - events.filter(ts => ts > time - HOUR).length),
    dailyRemaining:Math.max(0, dailyLimit - events.length)
  });
  async function load(time) {
    let text;
    try {
      text = await readFile(file, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
    if (text.length > 65536) throw new Error('Invalid quota state');
    const events = JSON.parse(text);
    if (!Array.isArray(events) || events.length > 1000 ||
        events.some(ts => !Number.isSafeInteger(ts) || ts < 0)) throw new Error('Invalid quota state');
    return events.filter(ts => ts > time - DAY);
  }

  return {
    async status() {
      const time = now();
      return view(await load(time), time);
    },
    async reserve() {
      const time = now();
      const events = await load(time);
      const quota = view(events, time);
      if (!quota.hourlyRemaining || !quota.dailyRemaining) return false;
      await mkdir(dirname(file), {recursive:true});
      const temp = file + '.' + randomUUID() + '.tmp';
      try {
        const handle = await open(temp, 'wx', 0o600);
        try {
          await handle.writeFile(JSON.stringify([...events, time]));
          await handle.sync();
        } finally { await handle.close(); }
        await rename(temp, file);
      } finally { await rm(temp, {force:true}); }
      return true;
    }
  };
}
