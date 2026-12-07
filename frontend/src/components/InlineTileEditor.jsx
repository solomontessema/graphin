import { useEffect, useRef, useState } from 'react';
import { WikiField } from './wikilinks.jsx';
import { composeText, linkFields, parseText } from '../inlineText.js';

/**
 * Editing a tile on the tile itself: its title, and one box holding its notes, its tags (#tag) and its references
 * ([name](address) lines at the end). It is saved when editing ends: Done, Ctrl+Enter, or a click anywhere else. Esc leaves
 * the tile as it was. onSave(fields) saves and rejects when the server refuses; onClose() ends editing.
 */
export default function InlineTileEditor({ node, onSave, onClose }) {
  const [start] = useState(() => ({ title: node.title, body: composeText(node) }));
  const [title, setTitle] = useState(start.title);
  const [body, setBody] = useState(start.body);
  const [error, setError] = useState('');
  const box = useRef(null);
  const titleBox = useRef(null);
  const latest = useRef({});
  latest.current = { title, body };
  const finished = useRef(false);

  useEffect(() => {
    titleBox.current?.querySelector('input')?.focus({ preventScroll: true });
  }, []);

  async function finish() {
    if (finished.current) return;
    const now = latest.current;
    if (now.title === start.title && now.body === start.body) {
      finished.current = true;
      onClose();
      return;
    }
    if (!now.title.trim()) {
      setError('Give the tile a title.');
      return;
    }
    finished.current = true;
    const { commentary, tags, links } = parseText(now.body);
    try {
      await onSave({ title: now.title.trim(), commentary, tags, ...linkFields(node, links) });
      onClose();
    } catch (e) {
      // The editor stays open with what was typed.
      finished.current = false;
      setError(e.message);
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
        aria-label="Notes, tags and references"
        placeholder={'Notes\n\n#tag\n[name](https://address)'}
        onKeyDown={keys}
      />
      {error && <div className="inline-error">{error}</div>}
      <div className="inline-foot">
        <span>#tag · [name](address) at the end · Esc cancels</span>
        <button type="button" onClick={finish} title="Save (Ctrl+Enter)">
          Done
        </button>
      </div>
    </div>
  );
}
