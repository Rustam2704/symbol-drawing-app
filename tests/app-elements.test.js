import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { queryAppElements } from "../modules/app-elements.js";

const markup = await readFile(new URL("../index.html", import.meta.url), "utf8");

// Answers the module's selectors from the page's own markup. Only the element itself is
// compared, not its parents.
function documentFromMarkup(html) {
  const elements = html.replace(/<!--[\s\S]*?-->/g, "").match(/<[a-z][^>]*>/gi).map((tag) => ({
    tagName: tag.match(/^<([\w-]+)/)[1],
    attributes: Object.fromEntries(
      [...tag.matchAll(/\s([\w-]+)(?:="([^"]*)")?/g)].map(([, name, value = ""]) => [name, value]),
    ),
  }));

  function fits({ tagName, attributes }, selector) {
    const parts = selector.split(" ").at(-1).match(/^[a-z]+|#[\w-]+|\.[\w-]+|\[[^\]]+\]/g);
    return parts.every((part) => {
      if (part[0] === "#") return attributes.id === part.slice(1);
      if (part[0] === ".") return (attributes.class || "").split(/\s+/).includes(part.slice(1));
      if (part[0] === "[") {
        const [name, value] = part.slice(1, -1).split("=");
        return name in attributes && (!value || value === `"${attributes[name]}"`);
      }
      return tagName === part;
    });
  }

  return {
    querySelector: (selector) => elements.find((element) => fits(element, selector)) || null,
    querySelectorAll: (selector) => elements.filter((element) => fits(element, selector)),
  };
}

test("index.html holds every element the application asks for", () => {
  const elements = queryAppElements(documentFromMarkup(markup));
  assert.equal(elements.canvas.attributes.id, "practiceCanvas");
  assert.equal(elements.colorSwatches.length, 3);
  assert.equal(elements.personalThemeButtons.length, 7);
});

test("the links to the pages of the program's server are not shown before the application knows that server", () => {
  const { pageNav } = queryAppElements(documentFromMarkup(markup));
  assert.ok("hidden" in pageNav.attributes);
});

test("application DOM contract fails fast for missing markup", () => {
  assert.throws(
    () => queryAppElements(documentFromMarkup(markup.replace('id="practiceCanvas"', ""))),
    /Required application element was not found: #practiceCanvas/,
  );
  assert.throws(
    () => queryAppElements(documentFromMarkup(markup.replace(/data-color-index/g, "data-other"))),
    /Required application control groups/,
  );
});
