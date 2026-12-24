import { createAsyncTaskQueue } from "./async-task-queue.js";

function ignoreDroppedTask(error) {
  if (error.name !== "AbortError") throw error;
}

export function createLibraryRenderer({
  container,
  getItemUrl,
  onSelectItem,
  onSelectPdfPage,
  renderPdfThumbnail,
}) {
  const thumbnailQueue = createAsyncTaskQueue({ concurrency: 2 });

  // Thumbnails belong to the list they were asked for and go with it.
  function removeList() {
    thumbnailQueue.clear();
    container.replaceChildren();
  }

  function renderMessage(message) {
    removeList();
    const empty = document.createElement("div");
    empty.className = "library-empty";
    empty.textContent = message;
    container.append(empty);
  }

  function renderItems(items) {
    if (!items.length) {
      renderMessage("No images or PDFs found in this folder.");
      return;
    }
    removeList();

    const fragment = document.createDocumentFragment();
    for (const item of items) {
      const button = document.createElement("button");
      button.className = "library-item";
      button.type = "button";
      button.title = item.name;
      button.addEventListener("click", () => onSelectItem(item));

      if (item.type === "pdf") {
        const thumb = document.createElement("div");
        thumb.className = "library-pdf-thumb";
        thumb.textContent = "PDF";
        button.append(thumb);
      } else {
        const image = document.createElement("img");
        image.src = getItemUrl(item);
        if (/\.svg$/i.test(item.name)) image.className = "is-line-drawing";
        image.alt = "";
        image.decoding = "async";
        image.loading = "lazy";
        button.append(image);
      }

      const name = document.createElement("span");
      name.className = "library-name";
      name.textContent = item.name.replace(/\.[^.]+$/, "");
      button.append(name);
      fragment.append(button);
    }
    container.append(fragment);
  }

  function renderPdfPages(pages) {
    removeList();

    const fragment = document.createDocumentFragment();
    const thumbnails = [];
    for (const pageNumber of pages) {
      const button = document.createElement("button");
      button.className = "library-item";
      button.type = "button";
      button.title = `Page ${pageNumber}`;
      button.addEventListener("click", () => onSelectPdfPage(pageNumber));

      const thumb = document.createElement("canvas");
      thumb.className = "library-page-thumb";
      button.append(thumb);

      const name = document.createElement("span");
      name.className = "library-name";
      name.textContent = `Page ${pageNumber}`;
      button.append(name);
      fragment.append(button);
      thumbnails.push([pageNumber, thumb]);
    }
    container.append(fragment);
    for (const [pageNumber, thumb] of thumbnails) {
      thumbnailQueue
        .run((signal) => renderPdfThumbnail(pageNumber, thumb, signal))
        .catch(ignoreDroppedTask);
    }
  }

  return { renderItems, renderMessage, renderPdfPages };
}
