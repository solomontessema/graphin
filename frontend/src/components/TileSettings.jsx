import { useEffect, useState } from 'react';
import StyleEditor from './StyleEditor.jsx';

/**
 * Everything about a tile that is not written in its text, shown under "More" while it is edited: when and where, shape,
 * colours, relationships, and deleting it. place and setPlace hold the time and place, which are saved with the text when
 * editing ends; shape, colours and relationships change at once.
 */
export default function TileSettings({ node, label, place, setPlace, edges, titles, onShape, onStyle, onDeleteEdge, onOpenTile, onDelete }) {
  const [countryNames, setCountryNames] = useState([]);
  // The countries of the world map are offered as you type; any other name can still be written.
  useEffect(() => {
    let live = true;
    import('../worldCountries.js').then((m) => live && setCountryNames(m.COUNTRIES.map((c) => c.n).sort()));
    return () => {
      live = false;
    };
  }, []);

  const field = (name) => ({ value: place[name], onChange: (e) => setPlace({ ...place, [name]: e.target.value }) });
  const related = edges.filter((e) => e.source_id === node.id || e.target_id === node.id);

  return (
    <div className="tile-settings nowheel">
      <h4>When and where</h4>
      <div className="place-grid">
        <label className="wide">
          Time
          <input {...field('time')} placeholder="1945, 1945-08-06, or -300000 for 300,000 BCE" maxLength={16} />
        </label>
        <label>
          Latitude
          <input type="number" step="any" min={-90} max={90} {...field('latitude')} />
        </label>
        <label>
          Longitude
          <input type="number" step="any" min={-180} max={180} {...field('longitude')} />
        </label>
        <label className="wide">
          Country
          <input {...field('country')} list={`countries-${node.id}`} maxLength={100} />
          <datalist id={`countries-${node.id}`}>
            {countryNames.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        </label>
      </div>

      {!label && (
        <>
          <h4>Shape</h4>
          <select value={node.shape || 'rect'} onChange={(e) => onShape(e.target.value)} aria-label="Shape of the tile">
            <option value="rect">Rectangle</option>
            <option value="rounded">Rounded rectangle</option>
            <option value="pill">Pill</option>
            <option value="ellipse">Ellipse</option>
            <option value="circle">Circle</option>
          </select>
        </>
      )}

      <h4>Appearance</h4>
      <StyleEditor
        key={node.id}
        style={node.style}
        fields={['fill', 'stroke', 'width', 'text']}
        labels={{ fill: 'Background', stroke: 'Frame colour', width: 'Frame width', text: 'Text colour' }}
        min={0}
        max={8}
        onSave={onStyle}
      />

      <h4>Relationships</h4>
      {related.length === 0 && <p className="settings-note">No links yet. Drag from one tile's handle to another.</p>}
      <ul className="relation-list">
        {related.map((edge) => {
          const outgoing = edge.source_id === node.id;
          const otherId = outgoing ? edge.target_id : edge.source_id;
          return (
            <li key={edge.id}>
              <span className="relation-text">
                {outgoing ? '→' : '←'} <em>{edge.relationship.replace(/_/g, ' ').toLowerCase()}</em>{' '}
                <button type="button" className="link-button" onClick={() => onOpenTile(otherId)}>
                  {titles.get(otherId) || 'Unknown'}
                </button>
                {edge.is_bidirectional && <span> (both ways)</span>}
              </span>
              <button type="button" className="ghost small" onClick={() => onDeleteEdge(edge)} aria-label="Remove relationship">
                ×
              </button>
            </li>
          );
        })}
      </ul>

      <button type="button" className="danger" onClick={onDelete}>
        {label ? 'Delete label' : 'Delete tile'}
      </button>
    </div>
  );
}
