// Daily usage limits, so one person (or a bot) can't use up the free Gemini allowance.
// Counts are kept per visitor (a hash of their IP address, never the address itself)
// and site-wide, per UTC day. Override the numbers with environment variables.
import { store } from "./store.mjs";

const LIMITS = {
  create: { perPerson: +process.env.LIMIT_CREATES_PER_PERSON || 8, site: +process.env.LIMIT_CREATES_SITE || 60 },
  submit: { perPerson: +process.env.LIMIT_SUBMITS_PER_PERSON || 30, site: 0 }, // 0 = no site-wide cap
};

const MESSAGES = {
  create: (n) => `You've set ${n} papers today, which is the daily limit. Come back tomorrow, or take one someone shared with you.`,
  submit: (n) => `You've handed in ${n} papers today, which is the daily limit. Come back tomorrow.`,
  site: () => "Marked has hit its daily limit for new papers. Come back tomorrow. Papers already shared can still be taken.",
};

const day = () => new Date().toISOString().slice(0, 10);

async function visitorKey(req) {
  const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || req.headers.get("x-real-ip") || "unknown";
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`marked:${ip}`));
  return Array.from(new Uint8Array(bytes).slice(0, 12), (b) => b.toString(16).padStart(2, "0")).join("");
}

export class QuotaError extends Error {
  constructor(message) { super(message); this.code = "LIMIT"; this.status = 429; }
}

// Throws QuotaError if the visitor (or the whole site) is over today's limit.
// Returns a function to call once the action succeeds, which records it.
export async function checkQuota(req, kind) {
  const lim = LIMITS[kind];
  const s = store("quota");
  const pKey = `${day()}-${kind}-${await visitorKey(req)}`;
  const sKey = `${day()}-${kind}-site`;
  const [p, site] = await Promise.all([s.get(pKey), lim.site ? s.get(sKey) : null]);
  const used = p?.n || 0;
  if (used >= lim.perPerson) throw new QuotaError(MESSAGES[kind](lim.perPerson));
  if (lim.site && (site?.n || 0) >= lim.site) throw new QuotaError(MESSAGES.site());
  return async () => {
    // Re-read just before writing so near-simultaneous actions are mostly counted.
    const writes = [s.get(pKey).then((cur) => s.setJSON(pKey, { n: (cur?.n || 0) + 1 }))];
    if (lim.site) writes.push(s.get(sKey).then((cur) => s.setJSON(sKey, { n: (cur?.n || 0) + 1 })));
    await Promise.all(writes).catch((err) => console.error("quota write failed", err));
  };
}
