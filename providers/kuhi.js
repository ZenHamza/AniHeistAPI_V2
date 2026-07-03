import { fetchEpisodes, fetchSources, smartExtract } from "../core/miruro.js";

function json(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
  });
}

export async function getEpisodes(anilistId, ctx = {}) {
  const data = await fetchEpisodes(anilistId);
  const providers = data.providers || {};
  const sub = [], dub = [];

  for (const [pName, pData] of Object.entries(providers)) {
    if (!pData?.episodes) continue;
    for (const audio of ["sub", "dub"]) {
      const list = pData.episodes[audio];
      if (!Array.isArray(list)) continue;
      const target = audio === "sub" ? sub : dub;
      for (const ep of list) {
        const num = ep.number;
        if (!num || target.some(e => e.number === num)) continue;
        target.push({
          id: `watch/kuhi/${anilistId}/${audio}/kuhi-${num}`,
          number: num,
          title: ep.title || `Episode ${num}`,
          duration: ep.duration ?? null,
          audio,
          image: ep.image ?? null,
          airDate: ep.airDate ?? null,
          description: ep.description ?? null,
          _episodeId: ep.id,
          _provider: pName,
        });
      }
    }
  }
  sub.sort((a, b) => a.number - b.number);
  dub.sort((a, b) => a.number - b.number);
  return { meta: { source: "kuhi" }, episodes: { sub, dub } };
}

async function handleWatch(anilistId, audio, epNum) {
  const cat = audio === "sub" ? "sub" : "dub";

  try {
    const data = await fetchEpisodes(anilistId);
    const providers = data.providers || {};
    const ranking = ["zoro", "bee", "telli", "arc", "yugen", "jet", "neo", "kiwi", "hop", "ally", "pewe", "moo", "bonk"];

    let found = null;
    for (const prov of ranking) {
      if (!providers[prov]) continue;
      const list = providers[prov]?.episodes?.[cat];
      if (!Array.isArray(list)) continue;
      const ep = list.find(e => e.number === epNum);
      if (ep) { found = { id: ep.id, provider: prov, cat }; break; }
    }

    if (!found) return json({ error: `Episode ${epNum} not found in Miruro` }, 404);

    const result = await fetchSources(found.id, found.provider, found.cat, anilistId);
    return json(result);
  } catch (e) {
    return json({ error: e.message }, 502);
  }
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET,OPTIONS", "Access-Control-Allow-Headers": "*" } });
    }
    try {
      const m = url.pathname.match(/^\/watch\/kuhi\/(\d+)\/(sub|dub)\/kuhi-(\d+)\/?$/);
      if (m) return await handleWatch(m[1], m[2], parseInt(m[3]));
      return json({ error: "Not found" }, 404);
    } catch (err) {
      return json({ error: err.message }, 500);
    }
  },
};
