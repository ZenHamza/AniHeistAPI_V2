import { getMedia } from "./anilist.js";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const AL_API = "https://graphql.anilist.co";

async function alQuery(query, variables = {}) {
  const res = await fetch(AL_API, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", "User-Agent": UA },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.errors?.[0]?.message || `AniList ${res.status}`);
  }
  const json = await res.json();
  if (json.errors) throw new Error(json.errors[0].message);
  return json.data;
}

const SEARCH_FIELDS = `
id title { romaji english native }
coverImage { large extraLarge }
bannerImage format season seasonYear
episodes duration status averageScore meanScore popularity favourites genres
source countryOfOrigin isAdult
studios(isMain: true) { nodes { name isAnimationStudio } }
nextAiringEpisode { episode airingAt timeUntilAiring }
startDate { year month day } endDate { year month day }
`;

const FULL_FIELDS = `
id idMal title { romaji english native }
description(asHtml: false)
coverImage { large extraLarge color } bannerImage
format season seasonYear episodes duration status
averageScore meanScore popularity favourites trending genres
tags { name rank isMediaSpoiler }
source countryOfOrigin isAdult hashtag synonyms siteUrl
trailer { id site thumbnail }
studios { nodes { id name isAnimationStudio siteUrl } }
nextAiringEpisode { episode airingAt timeUntilAiring }
startDate { year month day } endDate { year month day }
characters(sort: [ROLE, RELEVANCE], perPage: 25) {
  edges { role node { id name { full native } image { large } }
  voiceActors(language: JAPANESE) { id name { full native } image { large } languageV2 } }
}
staff(sort: RELEVANCE, perPage: 25) {
  edges { role node { id name { full native } image { large } } }
}
relations { edges { relationType(version: 2) node {
  id title { romaji english native } coverImage { large } format type status episodes meanScore
} } }
recommendations(sort: RATING_DESC, perPage: 10) {
  nodes { rating mediaRecommendation {
    id title { romaji english native } coverImage { large } format episodes status meanScore averageScore
  } }
}
externalLinks { url site type }
streamingEpisodes { title thumbnail url site }
stats { scoreDistribution { score amount } statusDistribution { status amount } }
`;

export async function searchAnime(query, page = 1, perPage = 20) {
  const q = `query($search:String,$page:Int,$perPage:Int){Page(page:$page,perPage:$perPage){pageInfo{total currentPage lastPage hasNextPage perPage}media(search:$search,type:ANIME,sort:SEARCH_MATCH){${SEARCH_FIELDS}}}}`;
  const data = await alQuery(q, { search: query, page, perPage });
  return data.Page;
}

export async function getSuggestions(query) {
  const q = `query($search:String){Page(page:1,perPage:8){media(search:$search,type:ANIME,sort:SEARCH_MATCH){id title{romaji english}coverImage{large}format status startDate{year}episodes}}}}`;
  const data = await alQuery(q, { search: query });
  return (data.Page?.media ?? []).map(m => ({
    id: m.id,
    title: m.title?.english || m.title?.romaji,
    title_romaji: m.title?.romaji,
    poster: m.coverImage?.large,
    format: m.format,
    status: m.status,
    year: m.startDate?.year,
    episodes: m.episodes,
  }));
}

export async function getAnimeInfo(id) {
  const q = `query($id:Int){Media(id:$id,type:ANIME){${FULL_FIELDS}}}`;
  const data = await alQuery(q, { id });
  if (!data.Media) throw new Error("Anime not found");
  return data.Media;
}

export async function getSpotlight() {
  const q = `query{Page(page:1,perPage:10){media(sort:[TRENDING_DESC,POPULARITY_DESC],type:ANIME){${SEARCH_FIELDS}}}}`;
  const data = await alQuery(q);
  return data.Page?.media ?? [];
}

export async function getCollection(sort, status = null, page = 1, perPage = 20) {
  const statusFilter = status ? `, status: ${status}` : "";
  const q = `query($page:Int,$perPage:Int){Page(page:$page,perPage:$perPage){pageInfo{total currentPage lastPage hasNextPage perPage}media(type:ANIME,sort:[${sort}]${statusFilter}){${SEARCH_FIELDS}}}}`;
  const data = await alQuery(q, { page, perPage });
  return data.Page;
}

export async function getSchedule(page = 1, perPage = 20) {
  const q = `query($page:Int,$perPage:Int){Page(page:$page,perPage:$perPage){pageInfo{total currentPage lastPage hasNextPage perPage}airingSchedules(notYetAired:true,sort:TIME){episode airingAt timeUntilAiring media{${SEARCH_FIELDS}}}}}`;
  const data = await alQuery(q, { page, perPage });
  return data.Page;
}

export async function getCharacters(id, page = 1, perPage = 25) {
  const q = `query($id:Int,$page:Int,$perPage:Int){Media(id:$id,type:ANIME){id title{romaji english}characters(sort:[ROLE,RELEVANCE],page:$page,perPage:$perPage){pageInfo{total currentPage lastPage hasNextPage perPage}edges{role node{id name{full native userPreferred}image{large medium}description gender dateOfBirth{year month day}age favourites siteUrl}voiceActors{id name{full native}image{large}languageV2}}}}}}`;
  const data = await alQuery(q, { id, page, perPage });
  const media = data.Media;
  if (!media) throw new Error("Anime not found");
  const chars = media.characters || {};
  return {
    page: chars.pageInfo?.currentPage || page,
    perPage: chars.pageInfo?.perPage || perPage,
    total: chars.pageInfo?.total || 0,
    hasNextPage: chars.pageInfo?.hasNextPage || false,
    characters: chars.edges || [],
  };
}

export async function getRelations(id) {
  const q = `query($id:Int){Media(id:$id,type:ANIME){id title{romaji english}relations{edges{relationType(version:2)node{id title{romaji english native}coverImage{large}bannerImage format type status episodes meanScore averageScore popularity startDate{year month day}}}}}}}`;
  const data = await alQuery(q, { id });
  const media = data.Media;
  if (!media) throw new Error("Not found");
  return { id: media.id, title: media.title, relations: media.relations?.edges || [] };
}

export async function getRecommendations(id, page = 1, perPage = 10) {
  const q = `query($id:Int,$page:Int,$perPage:Int){Media(id:$id,type:ANIME){id title{romaji english}recommendations(sort:RATING_DESC,page:$page,perPage:$perPage){pageInfo{total currentPage lastPage hasNextPage perPage}nodes{rating mediaRecommendation{id title{romaji english native}coverImage{large extraLarge}bannerImage format episodes status meanScore averageScore popularity genres startDate{year}}}}}}}`;
  const data = await alQuery(q, { id, page, perPage });
  const media = data.Media;
  if (!media) throw new Error("Anime not found");
  const recs = media.recommendations || {};
  return {
    page: recs.pageInfo?.currentPage || page,
    perPage: recs.pageInfo?.perPage || perPage,
    total: recs.pageInfo?.total || 0,
    hasNextPage: recs.pageInfo?.hasNextPage || false,
    recommendations: recs.nodes || [],
  };
}

export async function getGenres() {
  const q = "query{GenreCollection}";
  const data = await alQuery(q);
  return data.GenreCollection || [];
}

export async function getFilterAnime(filters, page = 1, perPage = 20) {
  const args = ["type: ANIME", `sort: [${filters.sort || "POPULARITY_DESC"}]`];
  const vars = { page, perPage };
  if (filters.genre) { args.push("genre: $genre"); vars.genre = filters.genre; }
  if (filters.tag) { args.push("tag: $tag"); vars.tag = filters.tag; }
  if (filters.year) { args.push("seasonYear: $seasonYear"); vars.seasonYear = filters.year; }
  if (filters.season) { args.push("season: $season"); vars.season = filters.season.toUpperCase(); }
  if (filters.format) { args.push("format: $format"); vars.format = filters.format.toUpperCase(); }
  if (filters.status) { args.push("status: $status"); vars.status = filters.status.toUpperCase(); }

  const varTypes = Object.entries(vars).map(([k, v]) => {
    if (k === "page" || k === "perPage" || k === "seasonYear") return `$${k}: Int`;
    if (k === "genre" || k === "tag" || k === "season" || k === "format" || k === "status") return `$${k}: String`;
    return null;
  }).filter(Boolean).join(", ");

  const q = `query(${varTypes}){Page(page:$page,perPage:$perPage){pageInfo{total currentPage lastPage hasNextPage perPage}media(${args.join(",")}){${SEARCH_FIELDS}}}}`;
  const data = await alQuery(q, vars);
  return data.Page;
}

export async function resolveSearchQuery(query) {
  if (/^\d+$/.test(query)) {
    const id = parseInt(query);
    const media = await getMedia(id).catch(() => null);
    if (!media) throw new Error("Anime not found");
    return { id, format: media.format };
  }
  const q = `query($search:String){Page(page:1,perPage:1){media(search:$search,type:ANIME,sort:SEARCH_MATCH){id format}}}`;
  const data = await alQuery(q, { search: query.replace(/-/g, " ") });
  const m = data.Page?.media?.[0];
  if (!m) throw new Error("Anime not found");
  return { id: m.id, format: m.format };
}

function proxyImg(url) {
  if (url && (url.startsWith("http://") || url.startsWith("https://"))) {
    return `https://serveproxy.com/url?url=${url}`;
  }
  return url;
}

function deepProxyImages(obj) {
  const imageKeys = new Set(["coverImage", "bannerImage", "thumbnail", "poster", "image", "large", "medium", "extraLarge"]);
  if (obj && typeof obj === "object") {
    for (const [key, value] of Object.entries(obj)) {
      if (imageKeys.has(key) && typeof value === "string" && value.startsWith("http")) {
        obj[key] = proxyImg(value);
      } else if (typeof value === "object") {
        deepProxyImages(value);
      }
    }
  }
  return obj;
}

export { deepProxyImages };
