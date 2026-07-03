import { getMedia } from "./core/anilist.js";
import { mapAnimeIds } from "./core/mapper.js";
import { getEpisodesResponse } from "./core/episode-cache.js";
import { getAsync, setAsync, isFresh, mapTTL, WATCH_TTL, _CACHE_ENABLED } from "./core/smartcache.js";

import paheHandler from "./providers/animepahe.js";
import reanimeHandler from "./providers/reanime.js";
import anikotoHandler from "./providers/anikoto.js";
import animeggHandler from "./providers/animegg.js";
import aninekoHandler from "./providers/anineko.js";
import anidbappHandler from "./providers/anidbapp.js";
import kuhiHandler from "./providers/kuhi.js";

import {
  searchAnime, getSuggestions, getAnimeInfo, getSpotlight, getCollection,
  getSchedule, getCharacters, getRelations, getRecommendations, getGenres,
  getFilterAnime, resolveSearchQuery, deepProxyImages,
} from "./core/anilist-search.js";

import { fetchEpisodes, smartExtract } from "./core/miruro.js";

function json(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "public, max-age=300",
    },
  });
}

function rewriteRequest(request, newPath) {
  const u = new URL(request.url);
  u.pathname = newPath;
  return new Request(u.toString(), { method: request.method, headers: request.headers });
}

const watchInflight = new Map();

async function cachedWatch(cacheKey, handlerFn) {
  const entry = await getAsync(cacheKey);
  if (entry && isFresh(entry)) return json(entry.data);

  if (watchInflight.has(cacheKey)) {
    await watchInflight.get(cacheKey).catch(() => {});
    const warm = await getAsync(cacheKey);
    if (warm && isFresh(warm)) return json(warm.data);
    return handlerFn();
  }

  const promise = (async () => {
    const response = await handlerFn();
    if (response.status === 200) {
      try {
        const data = await response.clone().json();
        await setAsync(cacheKey, data, WATCH_TTL);
      } catch {}
    }
    return response;
  })();

  watchInflight.set(cacheKey, promise);
  try   { return await promise; }
  finally { watchInflight.delete(cacheKey); }
}

function firstSuccessful(promises) {
  return new Promise((resolve, reject) => {
    let settled = 0;
    const errors = [];
    for (const p of promises) {
      p.then(resolve).catch(err => {
        errors.push(err.message);
        settled++;
        if (settled === promises.length) {
          reject(new Error("All providers failed: " + errors.join("; ")));
        }
      });
    }
  });
}

function extractHlsStream(data) {
  if (data.streams) {
    const hls = data.streams.find(s => s.type === "hls");
    if (hls) return hls.url;
  }
  const audioKey = data.ssub ? "ssub" : data.sdub ? "sdub" : null;
  if (audioKey && data[audioKey]?.streams) {
    const hls = data[audioKey].streams.find(s => s.type === "hls");
    if (hls) return hls.url;
  }
  if (data.stream_url) return data.stream_url;
  return null;
}

async function safeJson(label, fn) {
  try { return await fn(); }
  catch (e) { return json({ error: `[${label}] ${e.message}` }, 502); }
}

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

async function proxyUrl(targetUrl, referer, forceBinary = false) {
  const res = await fetch(targetUrl, {
    headers: { "User-Agent": UA, Referer: referer, Accept: "*/*" },
  });
  const ct = res.headers.get("Content-Type") || "";
  const isM3U = !forceBinary && (ct.includes("mpegurl") || ct.includes("x-mpegurl") || targetUrl.includes(".m3u8") || targetUrl.includes(".m3u"));

  if (isM3U) {
    let text = await res.text();
    const base = targetUrl.substring(0, targetUrl.lastIndexOf("/") + 1);
    const lines = text.split("\n").map(line => {
      const s = line.trim();
      if (!s || s.startsWith("#")) return line;
      const abs = s.startsWith("http") ? s : s.startsWith("/") ? s : base + s;
      const proxy = abs.includes(".m3u8") ? "/proxy/m3u8" : "/proxy/segment";
      return `${proxy}?url=${encodeURIComponent(abs)}&referer=${encodeURIComponent(referer)}`;
    });
    return new Response(lines.join("\n"), {
      headers: { "Content-Type": "application/vnd.apple.mpegurl", "Access-Control-Allow-Origin": "*" },
    });
  }
  return new Response(res.body, {
    status: res.status,
    headers: { "Content-Type": "application/octet-stream", "Access-Control-Allow-Origin": "*" },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    let path = url.pathname;
    const origin = url.origin;

    // Strip /anime/ prefix for anime-app compatibility
    if (path.startsWith("/anime/")) path = path.replace(/^\/anime/, "");

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, OPTIONS",
          "Access-Control-Allow-Headers": "*",
        },
      });
    }

    let m;

    // ─── Proxy endpoints ───────────────────────────────────────────────────
    if (path === "/proxy/m3u8" || path === "/proxy/segment") {
      const targetUrl = url.searchParams.get("url");
      const referer = url.searchParams.get("referer") || "";
      if (!targetUrl) return json({ error: "Missing url param" }, 400);
      return proxyUrl(targetUrl, referer, path === "/proxy/segment");
    }

    // ─── Search & Discovery ────────────────────────────────────────────────
    if (path === "/search") {
      const q = url.searchParams.get("query") || "";
      const page = parseInt(url.searchParams.get("page") || "1");
      const perPage = Math.min(parseInt(url.searchParams.get("per_page") || "20"), 50);
      if (!q) return json({ error: "Missing query param" }, 400);
      return safeJson("search", async () => json(deepProxyImages(await searchAnime(q, page, perPage))));
    }

    if (path === "/suggestions") {
      const q = url.searchParams.get("query") || "";
      if (!q) return json({ suggestions: [] });
      return safeJson("suggestions", async () => json({ suggestions: await getSuggestions(q) }));
    }

    if (path === "/genres") {
      return safeJson("genres", async () => json({ genres: await getGenres() }));
    }

    if (path === "/spotlight") {
      return safeJson("spotlight", async () => json({ results: deepProxyImages(await getSpotlight()) }));
    }

    if (path === "/trending") {
      const page = parseInt(url.searchParams.get("page") || "1");
      const perPage = Math.min(parseInt(url.searchParams.get("per_page") || "20"), 50);
      return safeJson("trending", async () => json(deepProxyImages(await getCollection("TRENDING_DESC", null, page, perPage))));
    }

    if (path === "/popular") {
      const page = parseInt(url.searchParams.get("page") || "1");
      const perPage = Math.min(parseInt(url.searchParams.get("per_page") || "20"), 50);
      return safeJson("popular", async () => json(deepProxyImages(await getCollection("POPULARITY_DESC", null, page, perPage))));
    }

    if (path === "/upcoming") {
      const page = parseInt(url.searchParams.get("page") || "1");
      const perPage = Math.min(parseInt(url.searchParams.get("per_page") || "20"), 50);
      return safeJson("upcoming", async () => json(deepProxyImages(await getCollection("POPULARITY_DESC", "NOT_YET_RELEASED", page, perPage))));
    }

    if (path === "/recent") {
      const page = parseInt(url.searchParams.get("page") || "1");
      const perPage = Math.min(parseInt(url.searchParams.get("per_page") || "20"), 50);
      return safeJson("recent", async () => json(deepProxyImages(await getCollection("START_DATE_DESC", "RELEASING", page, perPage))));
    }

    if (path === "/schedule") {
      const page = parseInt(url.searchParams.get("page") || "1");
      const perPage = Math.min(parseInt(url.searchParams.get("per_page") || "20"), 50);
      return safeJson("schedule", async () => {
        const data = await getSchedule(page, perPage);
        const results = (data.airingSchedules || []).map(item => {
          const media = item.media || {};
          media.next_episode = item.episode;
          media.airingAt = item.airingAt;
          media.timeUntilAiring = item.timeUntilAiring;
          return media;
        });
        return json(deepProxyImages({
          page: data.pageInfo?.currentPage || page,
          perPage: data.pageInfo?.perPage || perPage,
          total: data.pageInfo?.total || 0,
          hasNextPage: data.pageInfo?.hasNextPage || false,
          results,
        }));
      });
    }

    if (path === "/filter") {
      const page = parseInt(url.searchParams.get("page") || "1");
      const perPage = Math.min(parseInt(url.searchParams.get("per_page") || "20"), 50);
      const filters = {
        genre: url.searchParams.get("genre"),
        tag: url.searchParams.get("tag"),
        year: url.searchParams.get("year") ? parseInt(url.searchParams.get("year")) : null,
        season: url.searchParams.get("season"),
        format: url.searchParams.get("format"),
        status: url.searchParams.get("status"),
        sort: url.searchParams.get("sort") || "POPULARITY_DESC",
      };
      return safeJson("filter", async () => json(deepProxyImages(await getFilterAnime(filters, page, perPage))));
    }

    // ─── Anime Details ─────────────────────────────────────────────────────
    m = path.match(/^\/info\/(\d+)\/?$/);
    if (m) {
      return safeJson("info", async () => json(deepProxyImages(await getAnimeInfo(parseInt(m[1])))));
    }

    m = path.match(/^\/anime\/(\d+)\/characters\/?$/);
    if (m) {
      const page = parseInt(url.searchParams.get("page") || "1");
      const perPage = Math.min(parseInt(url.searchParams.get("per_page") || "25"), 50);
      return safeJson("characters", async () => json(deepProxyImages(await getCharacters(parseInt(m[1]), page, perPage))));
    }

    m = path.match(/^\/anime\/(\d+)\/relations\/?$/);
    if (m) {
      return safeJson("relations", async () => json(deepProxyImages(await getRelations(parseInt(m[1])))));
    }

    m = path.match(/^\/anime\/(\d+)\/recommendations\/?$/);
    if (m) {
      const page = parseInt(url.searchParams.get("page") || "1");
      const perPage = Math.min(parseInt(url.searchParams.get("per_page") || "10"), 25);
      return safeJson("recommendations", async () => json(deepProxyImages(await getRecommendations(parseInt(m[1]), page, perPage))));
    }

    // ─── Map ───────────────────────────────────────────────────────────────
    m = path.match(/^\/map\/(\d+)\/?$/);
    if (m) {
      const anilistId = m[1];
      const cacheKey = `map:${anilistId}`;
      const entry = await getAsync(cacheKey);
      if (entry && isFresh(entry)) return json(entry.data);

      try {
        const [data, media] = await Promise.all([
          mapAnimeIds(anilistId),
          getMedia(anilistId).catch(() => null),
        ]);
        await setAsync(cacheKey, data, mapTTL(media?.status ?? "RELEASING"));
        return json(data);
      } catch (e) {
        if (entry) return json(entry.data);
        return json({ error: e.message }, 500);
      }
    }

    // ─── Episodes (Miruro primary, fallback to providers) ──────────────────
    m = path.match(/^\/episodes\/(\d+)\/?$/);
    if (m) {
      const anilistId = m[1];
      try {
        const miruroData = await fetchEpisodes(anilistId);
        return json(deepProxyImages(miruroData));
      } catch {
        // fallback to existing provider aggregation
        try {
          return json(await getEpisodesResponse(anilistId, env));
        } catch (e) {
          return json({ error: e.message }, 500);
        }
      }
    }

    // ─── Extract (Miruro sources, fallback to providers) ───────────────────
    m = path.match(/^\/extract\/([^/]+)\/?$/);
    if (m) {
      const query = m[1];
      const episode = parseInt(url.searchParams.get("e") || "1");
      const preferredProvider = url.searchParams.get("provider") || "";

      return safeJson("extract", async () => {
        let anilistId, format;

        if (/^\d+$/.test(query)) {
          anilistId = parseInt(query);
          const media = await getMedia(anilistId).catch(() => null);
          format = media?.format;
        } else {
          const resolved = await resolveSearchQuery(query);
          anilistId = resolved.id;
          format = resolved.format;
        }

        const ep = format === "MOVIE" ? 1 : episode;
        const audio = url.searchParams.get("audio") || "sub";

        // try Miruro first
        try {
          const result = await smartExtract(anilistId, ep);
          return json(deepProxyImages(result));
        } catch {}

        // try preferred provider if specified
        if (preferredProvider) {
          const provHandlers = {
            koto: (aid, e) => anikotoHandler.fetch(new Request(`${origin}/watch/koto/${aid}/${audio}/koto-${e}`)),
            neko: (aid, e) => aninekoHandler.fetch(new Request(`${origin}/watch/neko/${aid}/${audio}/neko-${e}`)),
            egg:  (aid, e) => animeggHandler.fetch(new Request(`${origin}/watch/egg/${aid}/${audio}/egg-${e}`)),
            pahe: (aid, e) => paheHandler.fetch(rewriteRequest(request, `/watch/${aid}/${audio}/${e}`)),
            rea:  (aid, e) => reanimeHandler.fetch(rewriteRequest(request, `/watch/${aid}/${audio}/${e}`)),
            anidb:(aid, e) => anidbappHandler.fetch(new Request(`${origin}/watch/anidb/${aid}/${audio}/anidb-${e}`)),
          };
          const handler = provHandlers[preferredProvider];
          if (handler) {
            try {
              const res = await handler(anilistId, ep);
              if (res.ok) {
                const data = await res.json();
                if (extractHlsStream(data)) {
                  const streams = data.ssub?.streams || data.sdub?.streams || data.streams || [];
                  return json({ ssub: { streams }, provider: preferredProvider });
                }
              }
            } catch {}
          }
        }

        // fallback to provider racing
        const provDefs = [
          { name: "pahe",  fn: () => paheHandler.fetch(rewriteRequest(request, `/watch/${anilistId}/${audio}/${ep}`)) },
          { name: "rea",   fn: () => reanimeHandler.fetch(rewriteRequest(request, `/watch/${anilistId}/${audio}/${ep}`)) },
          { name: "koto",  fn: () => anikotoHandler.fetch(new Request(`${origin}/watch/koto/${anilistId}/${audio}/koto-${ep}`)) },
          { name: "neko",  fn: () => aninekoHandler.fetch(new Request(`${origin}/watch/neko/${anilistId}/${audio}/neko-${ep}`)) },
          { name: "egg",   fn: () => animeggHandler.fetch(new Request(`${origin}/watch/egg/${anilistId}/${audio}/egg-${ep}`)) },
          { name: "anidb", fn: () => anidbappHandler.fetch(new Request(`${origin}/watch/anidb/${anilistId}/${audio}/anidb-${ep}`)) },
        ];
        const promises = provDefs.map(({ name, fn }) =>
          fn().then(async res => {
            if (!res.ok) throw new Error(`${name}: ${res.status}`);
            const data = await res.json();
            const m3u8 = extractHlsStream(data);
            if (!m3u8) throw new Error(`${name}: no hls`);
            return { provider: name, m3u8, referer: data.streams?.[0]?.referer || "", data };
          })
        );
        const result = await firstSuccessful(promises);

        // If winning provider has no subtitles, check subtitle-capable providers
        let allSubs = result.data.subtitles || result.data.ssub?.subtitles || [];
        if (!allSubs.length) {
          const subCandidates = provDefs.filter(p => ['pahe','rea','anidb'].includes(p.name));
          const subHits = await Promise.allSettled(subCandidates.map(p =>
            p.fn().then(async r => {
              if (!r.ok) return null;
              const d = await r.json();
              return d.subtitles || d.ssub?.subtitles || null;
            }).catch(() => null)
          ));
          for (const h of subHits) {
            if (h.status === 'fulfilled' && h.value?.length) { allSubs = h.value; break; }
          }
        }

        return json({ ssub: { streams: result.data.streams || [], subtitles: allSubs }, provider: result.provider });
      });
    }

    // ─── Watch routes ──────────────────────────────────────────────────────
    m = path.match(/^\/watch\/pahe\/(\d+)\/(sub|dub)\/pahe-(\d+)\/?$/);
    if (m) {
      const [, id, audio, ep] = m;
      return cachedWatch(`watch:pahe:${id}:${audio}:${ep}`, () => paheHandler.fetch(rewriteRequest(request, `/watch/${id}/${audio}/${ep}`)));
    }

    m = path.match(/^\/watch\/rea\/(\d+)\/(sub|dub)\/rea-(\d+)\/?$/);
    if (m) {
      const [, id, audio, ep] = m;
      return cachedWatch(`watch:rea:${id}:${audio}:${ep}`, () => reanimeHandler.fetch(rewriteRequest(request, `/watch/${id}/${audio}/${ep}`)));
    }

    m = path.match(/^\/stream\/rea\/(\d+)\/(sub|dub)\/(\d+)\/?$/);
    if (m) {
      const [, id, audio, ep] = m;
      return reanimeHandler.fetch(rewriteRequest(request, `/stream/${id}/${audio}/${ep}`));
    }

    m = path.match(/^\/watch\/koto\/(\d+)\/(sub|dub)\/koto-(\d+)\/?$/);
    if (m) {
      const [, id, audio, ep] = m;
      return cachedWatch(`watch:koto:${id}:${audio}:${ep}`, () => anikotoHandler.fetch(request));
    }

    m = path.match(/^\/watch\/egg\/(\d+)\/(sub|dub)\/egg-(\d+)\/?$/);
    if (m) {
      const [, id, audio, ep] = m;
      return cachedWatch(`watch:egg:${id}:${audio}:${ep}`, () => animeggHandler.fetch(request));
    }

    m = path.match(/^\/watch\/neko\/(\d+)\/(sub|dub)\/neko-(\d+)\/?$/);
    if (m) {
      const [, id, audio, ep] = m;
      return cachedWatch(`watch:neko:${id}:${audio}:${ep}`, () => aninekoHandler.fetch(request));
    }

    m = path.match(/^\/watch\/anidb\/(\d+)\/(sub|dub)\/anidb-(\d+)\/?$/);
    if (m) {
      const [, id, audio, ep] = m;
      return cachedWatch(`watch:anidb:${id}:${audio}:${ep}`, () => anidbappHandler.fetch(request));
    }

    m = path.match(/^\/watch\/kuhi\/(\d+)\/(sub|dub)\/kuhi-(\d+)\/?$/);
    if (m) {
      const [, id, audio, ep] = m;
      return cachedWatch(`watch:kuhi:${id}:${audio}:${ep}`, () => kuhiHandler.fetch(request));
    }

    // ─── Default (fastest m3u8 — kuhi first, then race providers) ──────────
    m = path.match(/^\/default\/(\d+)\/(sub|dub)\/(\d+)\/?$/);
    if (m) {
      const [, id, audio, ep] = m;
      const allProviders = [
        { name: "pahe",  fn: () => paheHandler.fetch(rewriteRequest(request, `/watch/${id}/${audio}/${ep}`)) },
        { name: "rea",   fn: () => reanimeHandler.fetch(rewriteRequest(request, `/watch/${id}/${audio}/${ep}`)) },
        { name: "koto",  fn: () => anikotoHandler.fetch(new Request(`${origin}/watch/koto/${id}/${audio}/koto-${ep}`)) },
        { name: "egg",   fn: () => animeggHandler.fetch(new Request(`${origin}/watch/egg/${id}/${audio}/egg-${ep}`)) },
        { name: "neko",  fn: () => aninekoHandler.fetch(new Request(`${origin}/watch/neko/${id}/${audio}/neko-${ep}`)) },
        { name: "anidb", fn: () => anidbappHandler.fetch(new Request(`${origin}/watch/anidb/${id}/${audio}/anidb-${ep}`)) },
        { name: "kuhi",  fn: () => kuhiHandler.fetch(new Request(`${origin}/watch/kuhi/${id}/${audio}/kuhi-${ep}`)) },
      ];

      const promises = allProviders.map(({ name, fn }) =>
        fn().then(async res => {
          if (!res.ok) throw new Error(`${name}: ${res.status}`);
          const data = await res.json();
          const m3u8 = extractHlsStream(data);
          if (!m3u8) throw new Error(`${name}: no hls stream`);
          return { provider: name, m3u8, data };
        })
      );

      try {
        const result = await firstSuccessful(promises);
        return json({ provider: result.provider, m3u8: result.m3u8, response: result.data });
      } catch (e) {
        return json({ error: e.message }, 502);
      }
    }

    // ─── Root ──────────────────────────────────────────────────────────────
    return json({
      name: "KuroAPI",
      cache: _CACHE_ENABLED,
      providers: ["kuhi (miruro)", "pahe", "rea", "koto", "egg", "neko", "anidb"],
      routes: [
        "/search?query=&page=&per_page=",
        "/suggestions?query=",
        "/genres",
        "/spotlight",
        "/trending?page=&per_page=",
        "/popular?page=&per_page=",
        "/upcoming?page=&per_page=",
        "/recent?page=&per_page=",
        "/schedule?page=&per_page=",
        "/filter?genre=&tag=&year=&season=&format=&status=&sort=&page=&per_page=",
        "/info/:anilistId",
        "/anime/:anilistId/characters?page=&per_page=",
        "/anime/:anilistId/relations",
        "/anime/:anilistId/recommendations?page=&per_page=",
        "/map/:anilistId",
        "/episodes/:anilistId",
        "/extract/:query?e=",
        "/watch/kuhi/:id/sub|dub/kuhi-:ep",
        "/watch/pahe/:id/sub|dub/pahe-:ep",
        "/watch/rea/:id/sub|dub/rea-:ep",
        "/stream/rea/:id/sub|dub/:ep",
        "/watch/koto/:id/sub|dub/koto-:ep",
        "/watch/egg/:id/sub|dub/egg-:ep",
        "/watch/neko/:id/sub|dub/neko-:ep",
        "/watch/anidb/:id/sub|dub/anidb-:ep",
        "/default/:id/sub|dub/:ep",
        "/proxy/m3u8?url=&referer=",
        "/proxy/segment?url=&referer=",
      ],
    });
  },
};
