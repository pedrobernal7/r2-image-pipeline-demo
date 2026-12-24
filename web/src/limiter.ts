import { DurableObject } from "cloudflare:workers";

interface Counter {
  count: number;
  resetAt: number;
}

/** One instance per client IP. Strongly consistent, so parallel requests cannot slip past. */
export class IpLimiter extends DurableObject {
  async isBlocked(name: string, limit: number): Promise<boolean> {
    const counter = await this.ctx.storage.get<Counter>(name);
    return !!counter && counter.resetAt > Date.now() && counter.count >= limit;
  }

  /** Counts one use. Returns false when the limit was already reached. */
  async consume(name: string, limit: number, windowSeconds: number): Promise<boolean> {
    const now = Date.now();
    let counter = await this.ctx.storage.get<Counter>(name);
    if (!counter || counter.resetAt <= now) counter = { count: 0, resetAt: now + windowSeconds * 1000 };
    if (counter.count >= limit) return false;
    counter.count++;
    await this.ctx.storage.put(name, counter);
    const alarm = await this.ctx.storage.getAlarm();
    if (!alarm || alarm < counter.resetAt) await this.ctx.storage.setAlarm(counter.resetAt);
    return true;
  }

  /** Every window has ended by now, so nothing about the IP needs to be kept. */
  override async alarm(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }
}
