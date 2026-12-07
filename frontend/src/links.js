import { youtubeThumbUrl } from './utils.js';

// A tile has one list of links: web pages, pictures, videos and PDFs, in the order they were added. What a link is
// follows from its address, so a tile needs no "type". Older tiles kept their first link in "url" and the others in
// "references"; linksOf reads both as one list.

const IMAGE = /\.(png|jpe?g|gif|webp|svg|avif)(\?|#|$)/i;
const PDF = /\.pdf(\?|#|$)/i;
const VIDEO_HOST = /(^|\.)(youtube\.com|youtu\.be|vimeo\.com)$/i;
const VIDEO_FILE = /\.(mp4|webm|mov|m4v)(\?|#|$)/i;

/** What a link points to: 'image', 'video', 'pdf' or 'page'. */
export function kindOf(url) {
  let host = '';
  let path = url;
  try {
    const parsed = new URL(url);
    host = parsed.hostname;
    path = parsed.pathname + parsed.search;
  } catch {
    // Not a valid address: treat it as a page.
  }
  if (IMAGE.test(path)) return 'image';
  if (PDF.test(path)) return 'pdf';
  if (VIDEO_HOST.test(host) || VIDEO_FILE.test(path)) return 'video';
  return 'page';
}

export const KIND_LABEL = { image: 'Image', video: 'Video', pdf: 'PDF', page: 'Page' };

// A link written in the notes: [name](address). A picture, ![...](...), is not counted. An address may hold brackets in
// pairs, as some Wikipedia addresses do.
const WRITTEN = /(?<!!)\[((?:\[[^[\]\n]*\]|[^[\]\n])*)\]\(\s*((?:[^\s()]|\([^\s()]*\))+)\s*\)/g;

/** A web address from what was written between the brackets, or null when it is not one. */
export function addressOf(written) {
  if (/^https?:\/\//i.test(written)) return written;
  return /^[\w-]+(\.[\w-]+)+([/?#]\S*)?$/.test(written) ? `https://${written}` : null;
}

/** The links written inside a tile's notes, as [{url, title?}]. Code (between backticks) is not read. */
export function noteLinks(text) {
  const plain = String(text || '').replace(/```[\s\S]*?(```|$)/g, ' ').replace(/`[^`\n]*`/g, ' ');
  const list = [];
  for (const match of plain.matchAll(WRITTEN)) {
    const url = addressOf(match[2]);
    // The name is shown as plain words, without the marks of bold or italic.
    const title = match[1].replace(/[*_]{1,2}([^*_]+)[*_]{1,2}/g, '$1').trim();
    if (url) list.push(title ? { url, title } : { url });
  }
  return list;
}

function unique(links) {
  const seen = new Set();
  return links.filter((link) => link?.url && !seen.has(link.url) && seen.add(link.url));
}

/** The links a tile keeps as its own: the first one first, without repeats. These are what editing changes. */
export function ownLinks(node) {
  return unique([...(node.url ? [{ url: node.url }] : []), ...(node.references || [])]);
}

/** Every reference of a tile: its own links, then the ones written in its notes. */
export function linksOf(node) {
  return unique([...ownLinks(node), ...noteLinks(node.commentary)]);
}

/**
 * The picture a tile shows on top: its first image or video link. For an image that is the image itself; for a video it
 * is the still YouTube publishes, or the tile's saved thumbnail. Returns null when the tile has no image or video.
 */
export function mediaOf(node) {
  const link = ownLinks(node).find((l) => ['image', 'video'].includes(kindOf(l.url)));
  if (!link) return null;
  const kind = kindOf(link.url);
  return { kind, url: link.url, src: kind === 'image' ? link.url : youtubeThumbUrl(link.url) || node.thumbnail_url || null };
}
