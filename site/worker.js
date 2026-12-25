// signs.fanatic.space: the files of the release (site/out, written by site/src/main.rs). An address
// that is none of them goes on to the server behind the name, as before this Worker was there.
// `wrangler delete` gives the whole name back to that server.
export default {
  async fetch(request, env) {
    const asset = await env.ASSETS.fetch(request);
    if (asset.status !== 404) return asset;
    return fetch(request);
  },
};
