const MIRURO_BASE_URLS = [
  "https://www.miruro.to",
  "https://www.miruro.bz",
  "https://www.miruro.ru",
  "https://www.miruro.tv",
  "https://www.miruro.online",
];

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

function encodePipeRequest(payload) {
  return btoa(JSON.stringify(payload)).replace(/=+$/, "");
}

async function decodePipeResponse(encoded) {
  const pad = 4 - (encoded.length % 4);
  const padded = pad === 4 ? encoded : encoded + "=".repeat(pad);
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);

  let decompressed;
  try {
    const { gunzipSync } = await import("node:zlib");
    decompressed = gunzipSync(Buffer.from(bytes)).toString("utf-8");
  } catch {
    const ds = new DecompressionStream("gzip");
    const writer = ds.writable.getWriter();
    writer.write(bytes);
    writer.close();
    const reader = ds.readable.getReader();
    const chunks = [];
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
    }
    const total = chunks.reduce((a, c) => a + c.length, 0);
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) { merged.set(c, offset); offset += c.length; }
    decompressed = new TextDecoder().decode(merged);
  }

  return JSON.parse(decompressed);
}

async function tryPipe(encodedReq) {
  for (const base of MIRURO_BASE_URLS) {
    const pipeUrl = `${base}/api/secure/pipe?e=${encodedReq}`;
    try {
      const res = await fetch(pipeUrl, {
        headers: { "User-Agent": UA, Referer: `${base}/`, Accept: "*/*" },
      });
      if (!res.ok) continue;
      const text = await res.text();
      return await decodePipeResponse(text.trim());
    } catch {}
  }
  throw new Error("All Miruro domains failed");
}

export async function fetchEpisodes(anilistId) {
  const payload = {
    path: "episodes",
    method: "GET",
    query: { anilistId },
    body: null,
    version: "0.1.0",
  };
  return tryPipe(encodePipeRequest(payload));
}

export async function fetchSources(episodeId, provider, category, anilistId) {
  const encId = btoa(episodeId).replace(/=+$/, "");
  const payload = {
    path: "sources",
    method: "GET",
    query: { episodeId: encId, provider, category, anilistId },
    body: null,
    version: "0.1.0",
  };
  return tryPipe(encodePipeRequest(payload));
}

export async function smartExtract(anilistId, episode = 1) {
  const data = await fetchEpisodes(anilistId);
  const providers = data.providers || {};

  if (!Object.keys(providers).length) throw new Error("No providers available");

  const ranking = ["zoro", "bee", "telli", "arc", "yugen", "jet", "neo", "kiwi", "hop", "ally", "pewe", "moo", "bonk"];

  let targetEpId = null, targetProvider = null, targetCat = null;

  for (const prov of ranking) {
    if (!providers[prov]) continue;
    const eps = providers[prov].episodes || {};
    for (const cat of ["sub", "dub", "raw"]) {
      if (!eps[cat]) continue;
      const list = Array.isArray(eps[cat]) ? eps[cat] : [];
      for (const ep of list) {
        if (ep.number === episode) {
          targetEpId = ep.id;
          targetProvider = prov;
          targetCat = cat;
          break;
        }
      }
      if (targetEpId) break;
    }
    if (targetEpId) break;
  }

  if (!targetEpId) throw new Error(`Episode ${episode} not found in any Miruro provider`);

  const toTry = [];
  toTry.push({ provider: targetProvider, cat: targetCat, id: targetEpId });

  for (const prov of ranking) {
    if (prov === targetProvider || !providers[prov]) continue;
    const eps = providers[prov].episodes || {};
    for (const cat of ["sub", "dub", "raw"]) {
      if (!eps[cat]) continue;
      const list = Array.isArray(eps[cat]) ? eps[cat] : [];
      for (const ep of list) {
        if (ep.number === episode) {
          toTry.push({ provider: prov, cat, id: ep.id });
          break;
        }
      }
    }
  }

  for (const t of toTry) {
    try {
      return await fetchSources(t.id, t.provider, t.cat, anilistId);
    } catch {}
  }

  throw new Error("All provider attempts failed");
}
