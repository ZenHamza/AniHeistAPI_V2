import http from "node:http";
import worker from "./index.js";

const PORT = process.env.PORT ?? 4000;

async function nodeToRequest(req) {
  const host = req.headers["host"] ?? `localhost:${PORT}`;
  const url = `http://${host}${req.url}`;

  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = chunks.length ? Buffer.concat(chunks) : null;

  return new Request(url, {
    method: req.method,
    headers: req.headers,
    body: body?.length ? body : undefined,
    duplex: "half",
  });
}

const server = http.createServer(async (req, res) => {
  console.log(`→ ${req.method} ${req.url}`);
  try {
    const request  = await nodeToRequest(req);
    const response = await worker.fetch(request, {});

    res.statusCode = response.status;
    for (const [k, v] of response.headers) res.setHeader(k, v);

    const buf = await response.arrayBuffer();
    res.end(Buffer.from(buf));
  } catch (err) {
    console.error("Unhandled error:", err);
    res.statusCode = 500;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ error: err.message }));
  }
});

server.listen(PORT, () => {
  console.log(`kuroapi dev server running at http://localhost:${PORT}`);
  console.log(`  GET /search?query=&page=&per_page=`);
  console.log(`  GET /suggestions?query=`);
  console.log(`  GET /genres`);
  console.log(`  GET /spotlight`);
  console.log(`  GET /trending?page=&per_page=`);
  console.log(`  GET /popular?page=&per_page=`);
  console.log(`  GET /upcoming?page=&per_page=`);
  console.log(`  GET /recent?page=&per_page=`);
  console.log(`  GET /schedule?page=&per_page=`);
  console.log(`  GET /filter?genre=&tag=&year=&season=&format=&status=&sort=`);
  console.log(`  GET /info/:anilistId`);
  console.log(`  GET /anime/:anilistId/characters`);
  console.log(`  GET /anime/:anilistId/relations`);
  console.log(`  GET /anime/:anilistId/recommendations`);
  console.log(`  GET /map/:anilistId`);
  console.log(`  GET /episodes/:anilistId`);
  console.log(`  GET /extract/:query?e=`);
  console.log(`  GET /watch/kuhi/:id/sub|dub/kuhi-:ep`);
  console.log(`  GET /watch/pahe/:id/sub|dub/pahe-:ep`);
  console.log(`  GET /watch/rea/:id/sub|dub/rea-:ep`);
  console.log(`  GET /stream/rea/:id/sub|dub/:ep`);
  console.log(`  GET /watch/koto/:id/sub|dub/koto-:ep`);
  console.log(`  GET /watch/egg/:id/sub|dub/egg-:ep`);
  console.log(`  GET /watch/neko/:id/sub|dub/neko-:ep`);
  console.log(`  GET /watch/anidb/:id/sub|dub/anidb-:ep`);
  console.log(`  GET /default/:id/sub|dub/:ep`);
  console.log(`  GET /proxy/m3u8?url=&referer=`);
  console.log(`  GET /proxy/segment?url=&referer=`);
});
