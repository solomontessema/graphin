import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { hostFromUrl } from '../utils.js';
import { KIND_LABEL, kindOf } from '../links.js';
import PageView, { useFramable } from './PageView.jsx';
import ImageViewer from './ImageViewer.jsx';
import { useWiki } from './wikilinks.jsx';

// The player address for a video link that can be shown in a frame, or null.
function videoEmbed(url) {
  const youtube = url.match(/(?:youtube\.com\/watch\?(?:.*&)?v=|youtu\.be\/|youtube\.com\/shorts\/)([\w-]{11})/);
  if (youtube) return `https://www.youtube.com/embed/${youtube[1]}`;
  const vimeo = url.match(/vimeo\.com\/(?:video\/)?(\d+)/);
  return vimeo ? `https://player.vimeo.com/video/${vimeo[1]}` : null;
}

/** What a reference is called: the title it was given, or the site it is on. */
export const referenceName = (reference) => reference.title || hostFromUrl(reference.url);

/** A small icon for what a reference points to: a web page, a PDF, a video or a picture. Its name is the tooltip. */
export function KindIcon({ kind }) {
  return (
    <svg className="ref-icon" viewBox="0 0 16 16" role="img" aria-label={KIND_LABEL[kind]}>
      <title>{KIND_LABEL[kind]}</title>
      {kind === 'pdf' && (
        <>
          <path d="M4 1.5h5.5L13 5v9.5H4z" />
          <path d="M9.5 1.5V5H13" />
        </>
      )}
      {kind === 'video' && (
        <>
          <rect x="1.5" y="3" width="13" height="10" rx="2" />
          <path d="M6.8 6.2v3.6l3.2-1.8z" fill="currentColor" />
        </>
      )}
      {kind === 'image' && (
        <>
          <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" />
          <circle cx="5.5" cy="6" r="1.2" />
          <path d="M2 12.5l3.5-3.5 2.5 2.5 2-2 3.5 3.5" />
        </>
      )}
      {kind === 'page' && (
        <>
          <circle cx="8" cy="8" r="6.5" />
          <path d="M1.5 8h13M8 1.5c2 2.2 2 10.8 0 13M8 1.5c-2 2.2-2 10.8 0 13" />
        </>
      )}
    </svg>
  );
}

/**
 * The preview window of one link. It is drawn on the page itself, not inside the tile, so the tile cannot cut it off or shrink
 * it with the zoom: it is always the same readable size on the screen. anchor is the place on the screen of what was hovered.
 * With beside, the window goes to the right of it, or to its left, so it does not cover the words being read; otherwise it
 * opens level with it. Either way it is kept inside the screen.
 */
export function LinkWindow({ reference, anchor, beside = false, onEnter, onLeave, onClose }) {
  const windowRef = useRef(null);
  const [place, setPlace] = useState(null);
  useLayoutEffect(() => {
    const el = windowRef.current;
    if (!el || !anchor) return;
    const box = el.getBoundingClientRect();
    const margin = 8;
    let left = anchor.left + 64;
    let { width } = box;
    if (beside) {
      // The side with more room is used, and the window is made narrower if it must be (but not unreadably narrow).
      const onRight = window.innerWidth - anchor.right - 12 - margin;
      const onLeft = anchor.left - 12 - margin;
      const fitsRight = onRight >= width || onRight >= onLeft;
      width = Math.min(width, Math.max(420, fitsRight ? onRight : onLeft));
      left = fitsRight ? anchor.right + 12 : anchor.left - width - 12;
    }
    setPlace({
      top: Math.min(Math.max(anchor.top, margin), Math.max(margin, window.innerHeight - box.height - margin)),
      left: Math.min(Math.max(left, margin), Math.max(margin, window.innerWidth - width - margin)),
      width: beside ? width : undefined,
    });
  }, [anchor, beside]);

  return createPortal(
    <div
      ref={windowRef}
      className="page-window ref-window ref-floating nowheel"
      style={place || { top: -9999, left: -9999 }}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
    >
      <div className="page-window-bar">
        <span className="ref-window-title">{referenceName(reference)}</span>
        <button
          type="button"
          className="ref-toggle"
          aria-label="Close preview"
          onClick={(event) => {
            event.stopPropagation();
            onClose();
          }}
        >
          ×
        </button>
      </div>
      <div className="ref-body">
        <ReferencePreview reference={reference} />
      </div>
    </div>,
    document.body
  );
}

/**
 * The links of a tile: any number of pages, pictures, videos and PDFs, listed under a "References:" heading. Hovering a link
 * opens a window that shows that link: a picture, a page in a frame where its site allows it, or a button to open it.
 * The window has a close button, and it also closes shortly after the pointer leaves the link and the window.
 * Clicking a link opens it in a new tab.
 */
export default function ReferencesBadge({ references }) {
  // Where the heading of the list was when a link was hovered, or null while no window is open.
  const [anchor, setAnchor] = useState(null);
  const [active, setActive] = useState(0);
  const closing = useRef(null);
  const blockRef = useRef(null);
  useEffect(() => () => clearTimeout(closing.current), []);

  const keep = () => clearTimeout(closing.current);
  const open = () => {
    keep();
    setAnchor((old) => old || blockRef.current.getBoundingClientRect());
  };
  const close = () => {
    keep();
    closing.current = setTimeout(() => setAnchor(null), 400);
  };

  const current = references[Math.min(active, references.length - 1)];

  return (
    <div className="ref-block nodrag" ref={blockRef}>
      <span className="ref-heading">References:</span>
      {anchor && (
        <LinkWindow
          reference={current}
          anchor={anchor}
          onEnter={keep}
          onLeave={close}
          onClose={() => {
            keep();
            setAnchor(null);
          }}
        />
      )}
      {/* Only the links open the preview window, so hovering the rest of the tile does not. */}
      <ul className="tile-ref-list" onMouseLeave={close}>
        {references.map((reference, i) => (
          <li key={`${i}-${reference.url}`}>
            <a
              href={reference.url}
              target="_blank"
              rel="noreferrer"
              title={reference.url}
              onClick={(event) => event.stopPropagation()}
              onMouseEnter={() => {
                setActive(i);
                open();
              }}
              onFocus={() => {
                setActive(i);
                open();
              }}
              onBlur={close}
            >
              <KindIcon kind={kindOf(reference.url)} />
              {referenceName(reference)}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Every reference of a tile as a link in a narrow list on the left, and the one picked (by hovering or focusing its link)
 * shown on the right. Used by the hover window and by the maximized view.
 */
export function ReferenceViewer({ references, active, onPick }) {
  const current = references[Math.min(active, references.length - 1)];
  return (
    <>
      <ul className="ref-list">
        {references.map((reference, i) => (
          <li key={`${i}-${reference.url}`}>
            <a
              href={reference.url}
              target="_blank"
              rel="noreferrer"
              className={i === active ? 'is-active' : undefined}
              title={reference.url}
              onMouseEnter={() => onPick(i)}
              onFocus={() => onPick(i)}
              onClick={(event) => event.stopPropagation()}
            >
              <KindIcon kind={kindOf(reference.url)} />
              {referenceName(reference)}
            </a>
          </li>
        ))}
      </ul>
      <ReferencePreview reference={current} />
    </>
  );
}

/** One reference shown on the right of the window: a picture, a page in a frame, or a button when the page cannot be framed. */
export function ReferencePreview({ reference }) {
  const kind = kindOf(reference.url);
  const image = kind === 'image';
  const embed = kind === 'video' ? videoEmbed(reference.url) : null;
  // Whether a page can be shown in a frame is asked of the server, which only answers signed-in people. Anyone looking at a share
  // link without an account gets the plain "Read on …" link for pages instead.
  const wiki = useWiki();
  const asked = useFramable(image || embed || !wiki.canCheckPages ? null : reference.url);
  const framable = wiki.canCheckPages ? asked : false;
  return (
    <div className="ref-preview">
      {image ? (
        <ImageViewer src={reference.url} alt={referenceName(reference)} />
      ) : embed ? (
        <iframe className="ref-video" src={embed} title={referenceName(reference)} allow="fullscreen; picture-in-picture" allowFullScreen />
      ) : framable === true ? (
        <PageView url={reference.url} title={referenceName(reference)} className="page-window-frame" />
      ) : (
        <a className="page-open-float ref-open" href={reference.url} target="_blank" rel="noreferrer">
          {framable === null ? 'Checking…' : `Read on ${hostFromUrl(reference.url)} ↗`}
        </a>
      )}
    </div>
  );
}
