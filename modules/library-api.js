export function isServerAbsent(error) {
  return error?.name === "ServerAbsentError";
}

function serverAbsentError(cause) {
  const error = new Error("The drawing app's server does not answer. Start it again and repeat.", { cause });
  error.name = "ServerAbsentError";
  return error;
}

export function createLibraryApi({ createUrl, fetchImpl = fetch }) {
  async function requestJson(url, options, fallbackMessage) {
    let response;
    try {
      response = await fetchImpl(url, options);
    } catch (error) {
      if (error?.name === "AbortError") throw error;
      throw serverAbsentError(error);
    }
    let payload;
    try {
      payload = await response.json();
    } catch (error) {
      if (error?.name === "AbortError") throw error;
      // The program's own server always answers in this form, errors included.
      throw serverAbsentError(error);
    }
    if (!response.ok || payload?.ok === false) {
      throw new Error(payload?.error || `${fallbackMessage} (${response.status})`);
    }
    return payload;
  }

  async function readFile(url) {
    const response = await fetchImpl(url);
    if (!response.ok) {
      throw new Error(`File loading failed (${response.status})`);
    }
    return response;
  }

  return {
    // The server shows a window for it, and does that for no address a mere link can lead to.
    async selectFile({ dir, x, y }) {
      return requestJson(
        "/api/select-file",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ dir, x, y }),
        },
        "File picker failed",
      );
    },

    async listImages(folder, { signal, fromLink = false } = {}) {
      return requestJson(
        createUrl("/api/images", { dir: folder, from: fromLink ? "link" : "" }),
        { cache: "no-store", signal },
        "The folder could not be read",
      );
    },

    async cropImage({ folder, name, version, dataUrl }) {
      return requestJson(
        "/api/crop-image",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ folder, name, version, dataUrl }),
        },
        "Crop failed",
      );
    },

    async readBuffer(url) {
      return (await readFile(url)).arrayBuffer();
    },
  };
}
