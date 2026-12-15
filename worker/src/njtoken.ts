import type { Env } from "./index";

// NJ Transit sign-in tokens are scarce (RailData allows about 5 new tokens a day),
// so one token is shared by every copy of the Worker: memory first, then the
// TOKENS KV namespace, and only then a fresh sign-in. The Cache API can't do this
// on workers.dev, where it is a no-op.
type Tok = { t: string; at: number };

const TTL_S = 20 * 3600;
const MEM = new Map<string, Tok>();
const FLIGHT = new Map<string, Promise<string>>();

const fresh = (v: Tok | null | undefined, stale?: string): v is Tok =>
  !!v?.t && v.t !== stale && Date.now() - v.at < TTL_S * 1000;

// `stale` is a token NJ Transit just rejected: skip it and get another.
export async function sharedToken(env: Env, name: string, login: () => Promise<string>, stale?: string): Promise<string> {
  const key = `token:${name}`;
  const m = MEM.get(key);
  if (fresh(m, stale)) return m.t;
  if (env.TOKENS) {
    const kv = await env.TOKENS.get<Tok>(key, "json");
    if (fresh(kv, stale)) {
      MEM.set(key, kv);
      return kv.t;
    }
  }
  let p = FLIGHT.get(key);
  if (!p) {
    p = (async () => {
      const v = { t: await login(), at: Date.now() };
      MEM.set(key, v);
      if (env.TOKENS) await env.TOKENS.put(key, JSON.stringify(v), { expirationTtl: TTL_S });
      return v.t;
    })().finally(() => FLIGHT.delete(key));
    FLIGHT.set(key, p);
  }
  return p;
}
