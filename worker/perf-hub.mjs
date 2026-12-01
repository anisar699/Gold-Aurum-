// Runs the performance tracker (perf.mjs) for one mode per call, in a Durable Object: each call is its own
// invocation with its own CPU budget (the cron's own budget stays for collecting candles), and the zone cache
// survives between runs while the object stays in memory.
import { DurableObject } from 'cloudflare:workers';
import * as E from './engine.gen.mjs';
import { trackMode } from './perf.mjs';

export class PerfHub extends DurableObject {
  constructor(ctx, env) { super(ctx, env); this.zc = {}; }
  async track(mode) {
    if (Object.keys(this.zc).length > 8) this.zc = {};
    return trackMode(this.env.DB, E, mode === 'intraday' ? 'intraday' : 'scalp', this.zc, Math.floor(Date.now() / 1000));
  }
}
