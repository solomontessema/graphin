import { useEffect, useRef, useState } from 'react';
import { WikiField } from './wikilinks.jsx';
import TileSettings from './TileSettings.jsx';
import { composeText, linkFields, parseText } from '../inlineText.js';

/**
 * Editing a tile on the tile itself: its title, and one box holding its notes, its tags (#tag) and its references
 * ([name](address) lines at the end). It is saved when editing ends: Done, Ctrl+Enter, or a click anywhere else. Esc leaves
 * the tile as it was. onSave(fields) saves and rejects when the server refuses; onClose() ends editing. "More" opens the rest
 * of the tile's settings (see TileSettings), for which settings holds what they need. A label (label true) keeps its text as
 * it is written: no tags or references are read from it.
 */
export default function InlineTileEditor({ node, label = false, settings, onSave, onClose }) {
  const [start] = useState(() => ({
    title: node.title,
    body: label ? node.commentary || '' : composeText(node),
    place: { time: node.time || '', latitude: node.latitude ?? '', longitude: node.longitude ?? '', country: node.country || '' },
  }));
  const [place, setPlace] = useState(start.place);
  const [more, setMore] = useState(false);
  const [title, setTitle] = useState(start.title);
  const [body, setBody] = useState(start.body);
  const [error, setError] = useState('');
  const box = useRef(null);
  const titleBox = useRef(null);
  const latest = useRef({});
  latest.current = { title, body, place };
  const finished = useRef(false);

  useEffect(() => {
    titleBox.current?.querySelector('input')?.focus({ preventScroll: true });
  }, []);

  // Opening "More" makes the tile taller, so the view is moved up if its lower part is off the screen.
  useEffect(() => {
    if (more) requestAnimationFrame(() => settings?.reveal(box.current));
  }, [more]);

  // Only what was changed is saved, so editing the place of a tile does not rewrite its notes.
  function changes() {
    const now = latest.current;
    const fields = {};
    if (now.title !== start.title) fields.title = now.title.trim();
    if (now.body !== start.body) {
      if (label) fields.commentary = now.body.trim() || null;
      else {
        const { commentary, tags, links } = parseText(now.body);
        Object.assign(fields, { commentary, tags, ...linkFields(node, links) });
      }
    }
    const { time, latitude, longitude, country } = now.place;
    if (time !== start.place.time) fields.time = time.trim() || null;
    if (latitude !== start.place.latitude) fields.latitude = latitude === '' ? null : Number(latitude);
    if (longitude !== start.place.longitude) fields.longitude = longitude === '' ? null : Number(longitude);
    if (country !== start.place.country) fields.country = country.trim() || null;
    return fields;
  }

  // Ends editing, saving what changed. Returns false when it could not, and the editor stays open.
  async function finish() {
    if (finished.current) return true;
    const fields = changes();
    if (Object.keys(fields).length === 0) {
      finished.current = true;
      onClose();
      return true;
    }
    if (!latest.current.title.trim()) {
      setError('Give it a title.');
      return false;
    }
    finished.current = true;
    try {
      await onSave(fields);
      onClose();
      return true;
    } catch (e) {
      // The editor stays open with what was typed.
      finished.current = false;
      setError(e.message);
      return false;
    }
  }

  function cancel() {
    finished.current = true;
    onClose();
  }

  // A press anywhere outside the editor ends editing. It is watched on the way down, because the canvas keeps some presses to itself.
  const finishRef = useRef(finish);
  finishRef.current = finish;
  useEffect(() => {
    const outside = (event) => {
      if (!box.current?.contains(event.target)) finishRef.current();
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, []);

  function keys(event) {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      finish();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }
  }

  const stop = (event) => event.stopPropagation();
  const rows = Math.min(18, Math.max(6, body.split('\n').reduce((n, line) => n + Math.max(1, Math.ceil(line.length / 48)), 1)));

  return (
    <div ref={box} className="inline-editor nodrag nopan nowheel" onClick={stop} onDoubleClick={stop}>
      <div ref={titleBox}>
        <WikiField
          as="input"
          className="inline-title"
          value={title}
          onValue={setTitle}
          exceptId={node.id}
          maxLength={255}
          aria-label="Title"
          placeholder="Title"
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey) {
              event.preventDefault();
              box.current.querySelector('textarea')?.focus();
            } else keys(event);
          }}
        />
      </div>
      <WikiField
        className="inline-body"
        value={body}
        onValue={setBody}
        exceptId={node.id}
        rows={rows}
        aria-label={label ? 'Text of the label' : 'Notes, tags and references'}
        placeholder={label ? 'Text' : 'Notes\n\n#tag\n[name](https://address)'}
        onKeyDown={keys}
      />
      {error && <div className="inline-error">{error}</div>}
      <div className="inline-foot">
        <button type="button" className="ghost small" onClick={() => setMore(!more)} aria-expanded={more}>
          {more ? 'Less ▴' : 'More ▾'}
        </button>
        <span>{label ? 'Esc cancels' : '#tag · [name](address) at the end · Esc cancels'}</span>
        <button type="button" onClick={finish} title="Save (Ctrl+Enter)">
          Done
        </button>
      </div>
      {more && (
        <TileSettings
          node={node}
          label={label}
          place={place}
          setPlace={setPlace}
          {...settings}
          onOpenTile={async (id) => {
            if (await finish()) settings.onOpenTile(id);
          }}
        />
      )}
    </div>
  );
}
