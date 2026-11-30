// AI content pack: one-sheet copy, post-meeting email, and social post, written in the selected brand's voice.
// POST /api/generate  { brand, client, contact, intel, sender }
// Runs on Vercel AI Gateway. Auth: AI_GATEWAY_API_KEY env var, or the project's Vercel OIDC token.

const MODEL = process.env.IZTIC_MODEL || 'anthropic/claude-sonnet-5.5';
// Free-tier teams can't use every model: on a 403/404 we step down this list, fastest first,
// and remember the one that worked while the function stays warm.
const FALLBACKS = [MODEL, 'google/gemini-2.5-flash', 'openai/gpt-4.1-mini', 'openai/gpt-5-mini', 'anthropic/claude-haiku-4.5'];
let working = null;
const clip = (s, n) => String(s == null ? '' : s).slice(0, n);

async function callGateway(token, payload, signal) {
  const order = working ? [working].concat(FALLBACKS.filter((m) => m !== working)) : FALLBACKS;
  let last;
  for (const model of order) {
    const extra = model.startsWith('openai/gpt-5') ? { reasoning_effort: 'minimal' } : {};
    const r = await fetch('https://ai-gateway.vercel.sh/v1/chat/completions', { method: 'POST', signal, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ ...payload, ...extra, model }) });
    if (r.ok) { working = model; return { r, model }; }
    last = { r, model, detail: (await r.text()).slice(0, 300) };
    if (r.status !== 403 && r.status !== 404 && r.status !== 400) break;
  }
  return last;
}

function systemPrompt(b) {
  const services = (b.services || []).map((s) => `- ${s.name}: ${s.desc}`).join('\n');
  return `You are the marketing coordinator for ${b.name}. You draft client-facing content that the CMO reviews and approves before anything is sent.

BRAND PROFILE
Name: ${b.name}
Tagline: ${b.sub || ''}
About: ${b.about || ''}
Values: ${b.values || ''}
Proof you may use exactly as written (and nothing else): ${b.proof || 'none'}
Stats you may use exactly as written (and nothing else): ${b.stats || 'none'}
Closing line style: ${b.cta || ''}
Voice: ${b.voice || 'Clear, professional, plain English.'}

SERVICES (the only things ${b.name} may offer)
${services}

RULES
- Offer only services from the list above, using their exact names. Pick the 1 to 3 that directly answer what the client said. Leave the rest out.
- If nothing on the list fits, return an empty services array and leave every other field empty.
- Never invent numbers, case studies, client names, timelines, prices, or facts. Use only the brand profile and the meeting notes.
- Reflect the client's need in their own words from the notes.
- Follow the brand voice. No emoji. No exclamation marks.

Return ONLY a JSON object, no markdown, in this exact shape:
{"services":["exact service name"],"hook":"one sentence for the top of a one-sheet, max 30 words, about the client's need","bullets":["three short lines, each tying one chosen service to the client's need"],"email":{"subject":"...","body":"..."},"social":{"text":"..."}}

EMAIL: a post-meeting follow-up from the sender to the person they met. Thank them for the time, recap what they said they are working on, map each chosen service to that need, propose one concrete next step, sign off with the sender's name and ${b.name}. 120 to 180 words. Plain text with line breaks.
SOCIAL: a LinkedIn post in the sender's voice about the theme of the meeting. Do not name the client or share anything from a private meeting. 60 to 110 words.`;
}

module.exports = async (req, res) => {
  const token = process.env.AI_GATEWAY_API_KEY || req.headers['x-vercel-oidc-token'] || process.env.VERCEL_OIDC_TOKEN;
  if (req.method === 'GET' && req.query && req.query.ping) {
    // Health check: a 1-token call that proves the gateway connection works.
    if (!token) return res.status(503).json({ ok: false, auth: 'none' });
    const out = await callGateway(token, { max_tokens: 1, messages: [{ role: 'user', content: 'Hi' }] });
    return res.status(out.r.ok ? 200 : 502).json({ ok: out.r.ok, status: out.r.status, auth: process.env.AI_GATEWAY_API_KEY ? 'key' : 'oidc', model: out.model, detail: out.detail || '' });
  }
  if (req.method === 'GET' && req.query && req.query.selftest) {
    req.body = { brand: { name: 'OLLIN', sub: 'Earn the conversation.', about: 'OLLIN finds the one thing worth acting on, verifies it, and puts it in front of a person who decides.', voice: 'A sharp senior rep. Short declaratives. No hype, no exclamation marks, no emoji.', cta: 'Let’s talk.', services: [{ name: 'Signals', desc: 'Hiring, funding, and leadership moves worth acting on.' }, { name: 'Client mapping', desc: 'Know who matters: the buyer who owns the pain.' }, { name: 'Campaigns', desc: 'Outreach drafts grounded in verified facts.' }, { name: 'Redeploy', desc: 'Find the next seat before a consultant rolls off.' }] }, client: 'High5', contact: 'Jordan Lee, Director of Technology', sender: 'Marcos Cuellar', intel: 'High5 is creating a Center of Excellence for AI enablement. They want to find enterprise accounts starting AI programs, know who to call, and start outreach in Q1.' };
    req.method = 'POST'; delete req.headers.origin;
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  const origin = req.headers.origin || '';
  if (origin && !origin.includes(req.headers.host || '')) return res.status(403).json({ error: 'Not allowed' });
  if (!token) return res.status(503).json({ error: 'AI is not configured' });

  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  const b = body.brand || {};
  const brand = {
    name: clip(b.name, 80), sub: clip(b.sub, 200), about: clip(b.about, 1200), values: clip(b.values, 300),
    proof: clip(b.proof, 400), stats: clip(b.stats, 400), cta: clip(b.cta, 200), voice: clip(b.voice, 800),
    services: (Array.isArray(b.services) ? b.services : []).slice(0, 12).map((s) => ({ name: clip(s.name, 80), desc: clip(s.desc, 300) })),
  };
  if (!brand.name || !brand.services.length) return res.status(400).json({ error: 'Brand has no services' });
  const user = `Client company: ${clip(body.client, 120) || 'not given'}
Person I met: ${clip(body.contact, 160) || 'not given'}
Sender (me): ${clip(body.sender, 160) || 'not given'}

Meeting notes, in my words:
${clip(body.intel, 4000)}`;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 55000);
    const out = await callGateway(token, { max_tokens: 2500, messages: [{ role: 'system', content: systemPrompt(brand) }, { role: 'user', content: user }] }, controller.signal);
    const r = out.r;
    clearTimeout(timer);
    if (!r.ok) { console.error('gateway', r.status, out.detail); return res.status(502).json({ error: 'AI gateway error ' + r.status }); }
    const data = await r.json();
    const text = (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '';
    const json = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
    const names = new Set(brand.services.map((s) => s.name));
    json.services = (json.services || []).filter((n) => names.has(n)).slice(0, 3);
    json.model = out.model;
    return res.status(200).json(json);
  } catch (e) {
    console.error('generate failed', e && e.message);
    return res.status(502).json({ error: 'AI draft failed' });
  }
};
