// signs.fanatic.space: the files of the release (site/out, written by site/src/main.rs). An address
// that is none of them goes on to the server behind the name, as before this Worker was there.
// Addresses under /r/ belong to the releases alone and never go on: a browser keeps what it gets
// there as a file of the release.
//
// `wrangler delete` gives the name back to that server only for browsers that have never opened the
// site. One that has goes on showing the pad from what its service worker (site/sw.js) has stored,
// until that worker is replaced or removed.
export default {
  async fetch(request, env) {
    const asset = await env.ASSETS.fetch(request);
    if (asset.status !== 404) return asset;
    if (new URL(request.url).pathname.startsWith("/r/")) return notFound();
    return fetch(request);
  },
};

// An answer of its own, because the one of the assets may carry the lasting cache headers of /r/,
// and a file that is missing while its release is being published is there a moment later.
function notFound() {
  return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
}
