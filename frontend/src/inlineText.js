// The text of a tile as it is edited on the tile itself: the notes, then a line of tags written as in Logseq (#tag, or
// #[[a tag of several words]]), then one reference a line written [name](address). Reading it back, the tags and the reference lines are taken out of the notes again.

import { linksOf } from './links.js';
import { normalizeTag } from './tags.js';
import { hostFromUrl } from './utils.js';

// A line that is one link and nothing else.
const LINK_LINE = /^\s*\[((?:(?!\]\().)*)\]\((\S+)\)\s*$/;
// A tag: #word or #[[several words]], at the start of a line or after a space, a bracket, a comma or a semicolon. So the "#" of a
// web address or of "C#" is not one.
const TAG = /(?<=^|[\s(,;])#(?:\[\[([^[\]\n]+)\]\]|([\p{L}\p{N}_/-]+))/gu;

/** Whether a word after "#" is meant as a tag: it has a letter (so not "#1") and is not a colour such as #ff0000. */
const isTagWord = (word) => /\p{L}/u.test(word) && !(/\d/.test(word) && /^(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(word));

/** A tag as it is written in the text. */
const written = (tag) => (/^[\p{L}\p{N}_/-]+$/u.test(tag) && isTagWord(tag) ? `#${tag}` : `#[[${tag}]]`);

/** The name a link goes by when it was given none. */
const plainName = (url) => hostFromUrl(url) || url;

export function composeText(node) {
  const notes = (node.commentary || '').trimEnd();
  const tags = (node.tags || []).map(written).join(' ');
  const links = linksOf(node)
    .map((link) => `[${link.title || plainName(link.url)}](${link.url})`)
    .join('\n');
  const extras = [tags, links].filter(Boolean).join('\n');
  return [notes, extras].filter(Boolean).join('\n\n');
}

/** A web address from what was written between the brackets, or null when it is not one. */
function addressOf(written) {
  if (/^https?:\/\//i.test(written)) return written;
  return /^[\w-]+(\.[\w-]+)+([/?#]\S*)?$/.test(written) ? `https://${written}` : null;
}

/**
 * Reads the edited text back: { commentary, tags, links }.
 * - A line of only tags is taken out of the notes. A #tag inside a sentence tags the tile and leaves the word in place.
 * - Lines that are one link each, at the end of the text, are the tile's references. A link inside the notes stays there.
 * - Code (between backticks) is left as it is.
 */
export function parseText(text) {
  const tags = [];
  const addTag = (raw) => {
    const tag = normalizeTag(raw);
    if (tag && !tags.includes(tag)) tags.push(tag);
  };

  let fenced = false;
  const lines = [];
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
    const fence = /^\s*```/.test(line);
    if (fence) fenced = !fenced;
    if (fence || fenced) {
      lines.push({ text: line, code: true });
      continue;
    }
    const found = [...line.matchAll(TAG)].filter((m) => m[1] || isTagWord(m[2]));
    // A line that holds nothing but tags is taken out whole.
    const rest = line.replace(TAG, (all, long, word) => (long || isTagWord(word) ? '' : all));
    if (found.length > 0 && /^[\s,;]*$/.test(rest)) {
      for (const match of found) addTag(match[1] || match[2]);
      continue;
    }
    // Every other part between backticks is code.
    const kept = line
      .split('`')
      .map((part, i) =>
        i % 2 === 1
          ? part
          : part.replace(TAG, (all, long, word) => {
              if (!long && !isTagWord(word)) return all;
              addTag(long || word);
              return long || word;
            })
      )
      .join('`');
    lines.push({ text: kept, code: false });
  }

  const links = [];
  while (lines.length > 0) {
    const last = lines[lines.length - 1];
    if (!last.code && last.text.trim() === '') {
      lines.pop();
      continue;
    }
    const match = !last.code && last.text.match(LINK_LINE);
    const url = match && addressOf(match[2]);
    if (!url) break;
    const name = match[1].trim();
    links.unshift(name && name !== plainName(url) ? { url, title: name } : { url });
    lines.pop();
  }

  const commentary = lines.map((line) => line.text).join('\n').trim();
  return { commentary: commentary || null, tags, links: links.filter((l, i) => links.findIndex((m) => m.url === l.url) === i) };
}

/** What to save for a tile from its parsed links: its first, unnamed link stays in "url" if it was there before. */
export function linkFields(node, links) {
  const first = links[0];
  if (first && node.url && first.url === node.url && !first.title) return { url: node.url, references: links.slice(1) };
  return { url: null, references: links };
}
