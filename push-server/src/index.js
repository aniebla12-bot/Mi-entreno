/* Servidor de avisos de Mi entreno.
   La app le pide "avísame a tal hora" y, a esa hora, este servidor manda una notificación push al móvil,
   aunque la pantalla esté bloqueada. No guarda nada más que la suscripción del móvil y la hora del aviso.
   - GET  /key       → clave pública VAPID (la genera el propio servidor la primera vez)
   - POST /schedule  {sub, at}  → programa el aviso (at = milisegundos epoch)
   - POST /cancel    {sub}      → cancela el aviso pendiente
   Cada móvil tiene su propio Durable Object (nombrado por su endpoint), con una alarma. */

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "Content-Type": "application/json", ...CORS } });

const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64uStr = s => b64u(new TextEncoder().encode(s));

export default {
  async fetch(req, env) {
    if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
    const url = new URL(req.url);
    try {
      if (req.method === "GET" && url.pathname === "/key") {
        const keys = env.REST.get(env.REST.idFromName("__vapid__"));
        return json(await (await keys.fetch("https://do/key")).json());
      }
      if (req.method === "POST" && (url.pathname === "/schedule" || url.pathname === "/cancel")) {
        const body = await req.json();
        const ep = body && body.sub && body.sub.endpoint;
        if (typeof ep !== "string" || !/^https:\/\//.test(ep) || ep.length > 1000) return json({ error: "sub" }, 400);
        if (url.pathname === "/schedule") {
          const at = Number(body.at), now = Date.now();
          if (!isFinite(at) || at < now - 5000 || at > now + 30 * 60 * 1000) return json({ error: "at" }, 400);
        }
        const stub = env.REST.get(env.REST.idFromName(ep));
        return json(await (await stub.fetch("https://do" + url.pathname, { method: "POST", body: JSON.stringify(body) })).json());
      }
      if (url.pathname === "/") return json({ ok: true, app: "mi-entreno-push" });
      return json({ error: "not found" }, 404);
    } catch (e) {
      return json({ error: String(e && e.message || e) }, 500);
    }
  },
};

export class Rest {
  constructor(state, env) { this.state = state; this.env = env; }

  async fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === "/key") return json({ key: (await this.vapid()).pub });
    const body = await req.json();
    if (path === "/schedule") {
      await this.state.storage.put("sub", body.sub);
      await this.state.storage.put("at", Number(body.at));
      await this.state.storage.setAlarm(Math.max(Date.now(), Number(body.at)));
      return json({ ok: true, at: Number(body.at) });
    }
    if (path === "/cancel") {
      await this.state.storage.deleteAlarm();
      await this.state.storage.delete("at");
      return json({ ok: true });
    }
    return json({ error: "not found" }, 404);
  }

  async alarm() {
    const sub = await this.state.storage.get("sub");
    await this.state.storage.delete("at");
    if (!sub) return;
    const keysStub = this.env.REST.get(this.env.REST.idFromName("__vapid__"));
    const { jwk, pub } = await (await keysStub.fetch("https://do/jwk")).json();
    const res = await sendPush(sub.endpoint, jwk, pub);
    if (res.status === 404 || res.status === 410) await this.state.storage.deleteAll(); // suscripción caducada
  }

  /* claves VAPID, solo en el objeto "__vapid__" */
  async vapid() {
    let k = await this.state.storage.get("vapid");
    if (!k) {
      const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
      const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
      const raw = await crypto.subtle.exportKey("raw", pair.publicKey);
      k = { jwk, pub: b64u(raw) };
      await this.state.storage.put("vapid", k);
    }
    return k;
  }
}
// ruta interna para que los objetos de cada móvil lean la clave privada
const _fetch = Rest.prototype.fetch;
Rest.prototype.fetch = async function (req) {
  if (new URL(req.url).pathname === "/jwk") { const k = await this.vapid(); return json({ jwk: k.jwk, pub: k.pub }); }
  return _fetch.call(this, req);
};

/* Push sin contenido (la notificación la compone el service worker de la app), firmada con VAPID */
async function sendPush(endpoint, jwk, pub) {
  const aud = new URL(endpoint).origin;
  const head = b64uStr(JSON.stringify({ typ: "JWT", alg: "ES256" }));
  const claims = b64uStr(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: "mailto:mi-entreno@example.com" }));
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(`${head}.${claims}`));
  const jwt = `${head}.${claims}.${b64u(sig)}`;
  return fetch(endpoint, {
    method: "POST",
    headers: { TTL: "120", Urgency: "high", Authorization: `vapid t=${jwt}, k=${pub}`, "Content-Length": "0" },
  });
}
