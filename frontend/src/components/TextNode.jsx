import { useState } from 'react';
import { NodeResizer } from '@xyflow/react';
import NodeTools from './NodeTools.jsx';
import SideHandles from './SideHandles.jsx';
import { useDoubleClick } from '../useDoubleClick.js';
import RichText from './RichText.jsx';
import { WikiField } from './wikilinks.jsx';
import InlineTileEditor from './InlineTileEditor.jsx';

/**
 * A label: free text written straight on the canvas, without a box. Double-click to write; click away to save.
 */
export default function TextNode({ id, data, selected }) {
  const { node, actions, readOnly, editing, settings } = data;
  const [draft, setDraft] = useState(null);
  const text = node.commentary || '';
  const onDouble = useDoubleClick(() => setDraft(text));

  function finish() {
    const next = draft.trim() || null;
    setDraft(null);
    if (next !== (node.commentary || null)) actions.saveText(id, next);
  }

  return (
    <div
      className={`text-node${selected ? ' selected' : ''}${editing ? ' editing' : ''}`}
      style={editing ? { width: 380 } : node.width != null ? { width: node.width, minHeight: node.height } : undefined}
      onClick={() => !readOnly && !editing && draft === null && onDouble()}
    >
      <SideHandles />

      {!readOnly && !editing && <NodeTools label={node.title} onEdit={() => actions.edit(id)} onRemove={() => actions.remove(id)} />}

      <NodeResizer
        minWidth={120}
        minHeight={40}
        isVisible={selected && !readOnly}
        onResize={(_, box) => actions.resizeTile(id, box, false)}
        onResizeEnd={(_, box) => actions.resizeTile(id, box, true)}
        lineStyle={{ borderWidth: 6, borderColor: 'transparent' }}
      />

      {editing ? (
        <InlineTileEditor node={node} label settings={settings} onSave={(fields) => actions.saveInline(id, fields)} onClose={actions.closeInline} />
      ) : draft === null ? (
        <div className="text-body">{text ? <RichText text={text} /> : <span className="muted">Double-click to write</span>}</div>
      ) : (
        <WikiField
          className="text-input nodrag nowheel"
          autoFocus
          exceptId={id}
          onFocus={(e) => e.target.setSelectionRange(e.target.value.length, e.target.value.length)}
          value={draft}
          onValue={setDraft}
          onBlur={finish}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setDraft(null);
          }}
          rows={Math.max(2, draft.split('\n').length)}
        />
      )}
    </div>
  );
}
