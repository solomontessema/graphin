import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useNodesState,
  useReactFlow,
} from '@xyflow/react';
import { api } from '../api.js';
import { asHttpUrl, hostFromUrl } from '../utils.js';
import GraphNode from './GraphNode.jsx';
import ThemeToggle from './ThemeToggle.jsx';
import { STYLES } from '../sketch.js';
import { tilePaint } from '../tileLook.js';
import MaximizedTile, { TilePreviewWindow } from './MaximizedTile.jsx';
import { WikiContext } from './wikilinks.jsx';
import EdgeCard from './EdgeCard.jsx';
import RightToolbar, { ITEMS } from './RightToolbar.jsx';
import { convertShape } from '../shapes.js';
import NodeCard from './NodeCard.jsx';
import RelationDialog from './RelationDialog.jsx';
import TextNode from './TextNode.jsx';
import MapNode from './MapNode.jsx';
import ShapeNode, { SHAPE_DEFAULTS } from './ShapeNode.jsx';
import TimeBar from './TimeBar.jsx';
import { parseYear, toPosition } from '../timeScale.js';
import { MAP_HEIGHT, MAP_WIDTH } from '../worldMap.js';
import BookmarkletDialog from './BookmarkletDialog.jsx';
import ShareDialog from './ShareDialog.jsx';
import { LAYOUTS, computeLayout } from '../layouts.js';

import BendEdge from './BendEdge.jsx';
import TagPanel from './TagPanel.jsx';
import LayerPanel from './LayerPanel.jsx';
import { layerHidden, layerLook } from '../layers.js';
import { collectTags, matchesTags, tagColour } from '../tags.js';
import { presetFor } from '../relationships.js';
import NameEditor from './NameEditor.jsx';
import { DEFAULT_MAP_TYPE, MAP_TYPES } from '../mapTypes.js';
import { bendOf, ptsOf, withBend, withPts, withoutBend } from '../edgeBend.js';

const nodeTypes = { link: GraphNode, text: TextNode, map: MapNode, shape: ShapeNode };
const edgeTypes = { bend: BendEdge };

// The world map behind the Geo layout is a node of its own that is never saved, selected or moved.
const MAP_NODE = {
  id: '__map',
  type: 'map',
  position: { x: 0, y: 0 },
  width: MAP_WIDTH,
  height: MAP_HEIGHT,
  zIndex: -10,
  draggable: false,
  selectable: false,
  connectable: false,
  focusable: false,
  data: {},
};
// The default colour of a link's line. Direction is shown by small arrows on the line (see BendEdge), not arrowheads.
const EDGE_COLOR = '#7a869c';
// The card closes shortly after the pointer leaves both the node and the card.
const CLOSE_DELAY = 300;
const CARD_WIDTH = 380;
const CARD_MAX_HEIGHT = 460; // matches .node-card max-height in styles.css
// The title a new item gets when it is placed. Its details are added afterwards, from its edit icon.
const PLACEHOLDER_TITLE = { note: 'New tile', text: 'Text', shape: 'Shape' };
const CARD_GAP = 12;

/** True when two relationships join the same two items, in either direction. */
const samePair = (a, b) => (a.source_id === b.source_id && a.target_id === b.target_id) || (a.source_id === b.target_id && a.target_id === b.source_id);

/** Where the card goes: beside the node, on the right, or on the left when there is no room. */
function placeBeside(rect) {
  const height = Math.min(CARD_MAX_HEIGHT, window.innerHeight - 16);
  const right = rect.right + CARD_GAP;
  const left = right + CARD_WIDTH > window.innerWidth - 8 ? rect.left - CARD_WIDTH - CARD_GAP : right;
  const top = Math.min(Math.max(8, rect.top), window.innerHeight - height - 8);
  return { left: Math.max(8, left), top: Math.max(8, top) };
}

// The whole canvas as the server stores it: every item with its current position, and every link.
function canvasState(rfNodes, edges) {
  return {
    nodes: rfNodes.map((n) => ({ ...n.data.node, x: n.position.x, y: n.position.y })),
    edges: edges.map((e) => ({ ...e })),
  };
}

// The same canvas in a fixed order, so two states can be compared.
function stateKey(state) {
  const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return JSON.stringify({ nodes: [...state.nodes].sort(byId), edges: [...state.edges].sort(byId) });
}

function toFlowNode(node) {
  const type = node.type === 'text' ? 'text' : node.type === 'shape' ? 'shape' : 'link';
  return { id: node.id, type, position: { x: node.x, y: node.y }, data: { node } };
}

// The sides an arrow leaves and arrives on: the sides that face each other, so the arrow runs straight between
// the two items. The side is the one nearest the other item along its longer direction.
function sidesBetween(from, to) {
  if (!from || !to) return {};
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx >= 0
      ? { sourceHandle: 's-right', targetHandle: 't-left' }
      : { sourceHandle: 's-left', targetHandle: 't-right' };
  }
  return dy >= 0
    ? { sourceHandle: 's-bottom', targetHandle: 't-top' }
    : { sourceHandle: 's-top', targetHandle: 't-bottom' };
}

// A dashed outline of the tile that will be placed, under the pointer. It is centred on the pointer, as the tile is.
function PlacePreview({ type, at, zoom }) {
  return (
    <div className="place-preview" style={{ left: at.x - 115 * zoom, top: at.y - 40 * zoom, transform: `scale(${zoom})` }}>
      <div className="place-preview-title">{PLACEHOLDER_TITLE[type]}</div>
    </div>
  );
}

// What to tell the user at each step of drawing a shape, by how many points are fixed so far (0, 1, 2 or more).
const DRAW_HINT = {
  rect: ['Click the first corner of the rectangle. Esc cancels.', 'Click the opposite corner. Esc cancels.', ''],
  circle: ['Click the centre of the circle. Esc cancels.', 'Click to set the radius. Esc cancels.', ''],
  polygon: [
    'Click the first corner of the polygon. Esc cancels.',
    'Click the next corner. Backspace removes the last one. Esc cancels.',
    'Click the next corner, or click the first corner (or press Enter) to close the shape. Backspace undoes a corner.',
  ],
};

// The shape being drawn, following the pointer: rubber-banding from the fixed points to where the pointer is.
function DrawPreview({ drawing, pointer, toScreen }) {
  const { kind, points } = drawing;
  const fill = `rgba(37, 99, 235, 0.18)`;
  const pts = points.map((p) => toScreen(p));
  let body = null;
  if (kind === 'rect' && pts.length === 1) {
    const x = Math.min(pts[0].x, pointer.x);
    const y = Math.min(pts[0].y, pointer.y);
    body = <rect x={x} y={y} width={Math.abs(pointer.x - pts[0].x)} height={Math.abs(pointer.y - pts[0].y)} className="draw-shape" fill={fill} />;
  } else if (kind === 'circle' && pts.length === 1) {
    const r = Math.hypot(pointer.x - pts[0].x, pointer.y - pts[0].y);
    body = (
      <>
        <circle cx={pts[0].x} cy={pts[0].y} r={r} className="draw-shape" fill={fill} />
        <line x1={pts[0].x} y1={pts[0].y} x2={pointer.x} y2={pointer.y} className="draw-guide" />
      </>
    );
  } else if (kind === 'polygon' && pts.length > 0) {
    const all = [...pts, pointer].map((p) => `${p.x},${p.y}`).join(' ');
    const closing = pts.length >= 3 && Math.hypot(pointer.x - pts[0].x, pointer.y - pts[0].y) < 12;
    body = (
      <>
        <polygon points={all} className="draw-shape" fill={fill} />
        {pts.map((p, i) => (
          <circle key={i} cx={p.x} cy={p.y} r={i === 0 ? (closing ? 8 : 5) : 3.5} className={i === 0 ? 'draw-start' : 'draw-dot'} />
        ))}
      </>
    );
  }
  return (
    <svg className="draw-overlay" aria-hidden="true">
      {body}
      <circle cx={pointer.x} cy={pointer.y} r={3} className="draw-dot" />
    </svg>
  );
}

function firstLine(text, max) {
  return text.trim().split('\n')[0].slice(0, max);
}

/**
 * A network on a canvas. With readOnly it is the page of a share link: networkId is the link's secret, the graph is read from the
 * share endpoint, and nothing can be changed. onCopy copies the shared graph into the account of whoever is looking at it.
 */
export default function NetworkView({ networkId, user, onLogout, readOnly = false, onCopy, embed = false }) {
  return (
    <ReactFlowProvider>
      <Board networkId={networkId} user={user} onLogout={onLogout} readOnly={readOnly} onCopy={onCopy} embed={embed} />
    </ReactFlowProvider>
  );
}

function Board({ networkId, user, onLogout, readOnly, onCopy, embed }) {
  const { screenToFlowPosition, flowToScreenPosition, fitView, getNode, getViewport, getZoom, setCenter } = useReactFlow();
  const [networkName, setNetworkName] = useState('');
  const [renamingNetwork, setRenamingNetwork] = useState(false);
  // Tags (codes). The colours the user chose for them, the tags ticked to filter by, whether a filter needs any or all
  // of them, and how tiles are coloured by tag ('off', 'border' or 'fill', remembered for this network).
  const [tagColours, setTagColours] = useState({});
  const [tagFilter, setTagFilter] = useState(() => new Set());
  const [tagMatch, setTagMatch] = useState('any');
  const [tagPanelOpen, setTagPanelOpen] = useState(false);
  // Layers: named groups of tags (saved with the network), which layers are switched off, and whether the tiles in no layer
  // are. What is switched off is remembered in this browser for each graph, so it is still so after a refresh.
  const layersKey = `graphin:layers-off:${networkId}`;
  const savedLayers = (() => {
    try {
      return JSON.parse(window.localStorage.getItem(layersKey)) || {};
    } catch {
      return {};
    }
  })();
  const [layers, setLayers] = useState([]);
  const [layersOff, setLayersOff] = useState(() => new Set(Array.isArray(savedLayers.off) ? savedLayers.off : []));
  const [otherOff, setOtherOff] = useState(() => savedLayers.other === true);
  useEffect(() => {
    try {
      window.localStorage.setItem(layersKey, JSON.stringify({ off: [...layersOff], other: otherOff }));
    } catch {
      // Remembering the choice is a convenience only.
    }
  }, [layersKey, layersOff, otherOff]);
  // Where the layers sidebar is: 'pinned' (docked open), 'auto' (a slim tab that opens when the pointer is on it) or 'hidden'.
  // The choice is remembered in this browser. Until one is made, a graph with layers shows it pinned (on a phone, as a tab).
  const [layerChoice, setLayerChoice] = useState(() => {
    try {
      return window.localStorage.getItem('graphin:layer-mode');
    } catch {
      return null;
    }
  });
  const smallScreen = typeof window !== 'undefined' && window.matchMedia('(max-width: 640px)').matches;
  const layerMode = (() => {
    const mode = layerChoice || (layers.length > 0 ? (embed || smallScreen ? 'auto' : 'pinned') : 'hidden');
    return mode === 'pinned' && smallScreen ? 'auto' : mode;
  })();
  function chooseLayerMode(mode) {
    setLayerChoice(mode);
    try {
      window.localStorage.setItem('graphin:layer-mode', mode);
    } catch {
      /* the choice then lasts only for this visit */
    }
  }
  const tagModeKey = `graphin:tag-mode:${networkId}`;
  const [tagMode, setTagModeState] = useState(() => {
    try {
      return window.localStorage.getItem(tagModeKey) || 'off';
    } catch {
      return 'off';
    }
  });
  function setTagMode(mode) {
    setTagModeState(mode);
    try {
      window.localStorage.setItem(tagModeKey, mode);
    } catch {
      // Remembering the choice is a convenience only.
    }
  }
  const [rfNodes, setRfNodes, onNodesChange] = useNodesState([]);
  const [edges, setEdges] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('ALL');
  const [query, setQuery] = useState('');
  // The open card: { id, left, top, pinned }. A pinned card (after a click, or in Edit) stays until closed.
  const [card, setCard] = useState(null);
  const [cardMode, setCardMode] = useState('preview');
  const [pending, setPending] = useState(null);
  // The style card for a link: { id, left, top }, opened by clicking the link.
  const [edgeCard, setEdgeCard] = useState(null);
  // The tile shown enlarged over the whole canvas, with no lines between tiles: { id }.
  const [maximized, setMaximized] = useState(null);

  useEffect(() => {
    if (!maximized) return undefined;
    const onKey = (event) => {
      if (event.key === 'Escape') setMaximized(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [maximized]);

  // Wiki links in titles and notes: hover one to preview the tile it names, click it to open that tile. The handlers read the
  // current tiles from a ref, so the object handed to every tile stays the same between renders.
  const [wikiPreview, setWikiPreview] = useState(null);
  const wikiTimer = useRef(null);
  const tilesRef = useRef([]);
  const openMaximizedRef = useRef(() => {});
  const wiki = useMemo(() => {
    // A link names a tile by its title (capitals are ignored), or by its id.
    const find = (target) => {
      const wanted = String(target).trim().toLowerCase();
      const tiles = tilesRef.current.filter((n) => n.type !== 'shape' && n.type !== 'text');
      return tiles.find((n) => n.title.trim().toLowerCase() === wanted) || tiles.find((n) => n.id === String(target).trim()) || null;
    };
    return {
      // Whether a page's frameability can be checked: that needs an account, so it is not offered to a visitor of a share link.
      canCheckPages: !readOnly || Boolean(user),
      exists: (target) => find(target) !== null,
      open: (target) => {
        const tile = find(target);
        if (!tile) return;
        clearTimeout(wikiTimer.current);
        setWikiPreview(null);
        openMaximizedRef.current(tile.id);
      },
      preview: (target, element) => {
        const tile = find(target);
        if (!tile) return;
        clearTimeout(wikiTimer.current);
        setWikiPreview({ node: tile, rect: element.getBoundingClientRect() });
      },
      hide: () => {
        clearTimeout(wikiTimer.current);
        wikiTimer.current = setTimeout(() => setWikiPreview(null), 350);
      },
      // The titles of the tiles that begin with what has been typed after "[[", in alphabetical order, each title once.
      suggest: (typed, exceptId) => {
        const wanted = String(typed).trim().toLowerCase();
        const titles = tilesRef.current
          .filter((n) => n.id !== exceptId && n.type !== 'shape' && n.type !== 'text' && n.title.trim().toLowerCase().startsWith(wanted))
          .map((n) => n.title);
        return [...new Set(titles)].sort((a, b) => a.localeCompare(b)).slice(0, 8);
      },
    };
  }, [readOnly, Boolean(user)]);
  useEffect(() => () => clearTimeout(wikiTimer.current), []);
  // The kind of item the right-hand toolbar is placing ("webpage", "pdf", "image" or "note"), or null.
  // While it is set, the next click on the canvas puts a new item there.
  const [addType, setAddType] = useState(null);
  // True while a connection is being dragged between two items. The connection points show only then.
  const [connecting, setConnecting] = useState(false);
  // The format painter: 'source' while the look to copy is being picked, then { kind, style } while others are given it.
  const [painting, setPainting] = useState(null);
  useEffect(() => {
    if (!painting) return undefined;
    const onKey = (event) => {
      if (event.key === 'Escape') setPainting(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [painting]);
  // Where the pointer is while placing, so the new tile can be previewed under it.
  const [pointer, setPointer] = useState(null);
  // Drawing a shape, as in a CAD program: { kind: 'rect' | 'circle' | 'polygon', points } in canvas coordinates.
  // A rectangle takes two opposite corners, a circle its centre then a point on its edge, a polygon each corner.
  const [drawing, setDrawing] = useState(null);
  const [shapeMenu, setShapeMenu] = useState(false);
  const drawingRef = useRef(null);
  drawingRef.current = drawing;
  const drawKind = drawing?.kind;
  useEffect(() => {
    if (!addType && !drawKind) return undefined;
    const onKey = (event) => {
      if (event.key === 'Escape') {
        setAddType(null);
        setDrawing(null);
      } else if (event.key === 'Enter' && drawingRef.current?.kind === 'polygon') {
        finishDrawing(drawingRef.current);
      } else if (event.key === 'Backspace' && drawingRef.current?.kind === 'polygon') {
        setDrawing((d) => (d && d.points.length > 0 ? { ...d, points: d.points.slice(0, -1) } : d));
      }
    };
    const onMove = (event) => setPointer({ x: event.clientX, y: event.clientY });
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointermove', onMove);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointermove', onMove);
      setPointer(null);
    };
    // finishDrawing is read at the time of the key press, through drawingRef and the latest render's closure.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addType, drawKind]);
  const [showBookmarklet, setShowBookmarklet] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [layoutOpen, setLayoutOpen] = useState(false);
  // How tightly the force-directed layout packs items, 0 (loose) to 100 (tight).
  const [compactness, setCompactness] = useState(50);
  // Focus: show the whole network, or only the nodes linked to the selected one (1 or 2 links away).
  const [scope, setScope] = useState('all');
  const [selectedId, setSelectedId] = useState(null);
  // The canvas grid can be switched off. The choice is remembered on this computer.
  const [showGrid, setShowGrid] = useState(() => {
    try {
      return window.localStorage.getItem('graphin:grid') !== 'off';
    } catch {
      return true;
    }
  });

  // The look of the lines and outlines (clean, sketch, free hand or marker) is a setting of the graph: the owner chooses it and it
  // is saved with the graph, so a shared graph shows it too. A reader of a shared graph can choose another for themselves; that
  // choice is remembered in this browser.
  const [graphLook, setGraphLook] = useState('clean');
  const lookKey = `graphin:style:${networkId}`;
  const [readerLook, setReaderLook] = useState(() => {
    try {
      return window.localStorage.getItem(lookKey);
    } catch {
      return null;
    }
  });
  const look = readOnly && readerLook && STYLES.some((st) => st.id === readerLook) ? readerLook : graphLook;
  // What the tiles and arrows are given: nothing for the clean look.
  const sketchy = look === 'clean' ? '' : look;
  function chooseLook(next) {
    if (readOnly) {
      setReaderLook(next);
      try {
        window.localStorage.setItem(lookKey, next);
      } catch {
        // Remembering the choice is a convenience only.
      }
      return;
    }
    setGraphLook(next);
    api.setStyle(networkId, next).catch((e) => setError(e.message));
  }

  // The world map behind the Geo layout. Applying Geo turns it on, any other layout turns it off, and the button
  // switches it by hand. The choice is remembered for this network on this computer.
  const mapKey = `graphin:map:${networkId}`;
  // Until it is switched by hand, the map shows when most items have a place.
  const [mapChoice, setMapChoice] = useState(() => {
    try {
      return window.localStorage.getItem(mapKey);
    } catch {
      return null;
    }
  });
  const placedCount = rfNodes.filter((n) => n.data.node.latitude != null && n.data.node.longitude != null).length;
  const showMap = mapChoice === 'on';

  // The kind of map (geographic, political, topographic, ...), remembered on this computer for all networks.
  const [mapType, setMapTypeState] = useState(() => {
    try {
      const saved = window.localStorage.getItem('graphin:map-type');
      return MAP_TYPES.some((t) => t.id === saved) ? saved : DEFAULT_MAP_TYPE;
    } catch {
      return DEFAULT_MAP_TYPE;
    }
  });

  function setMapType(type) {
    setMapTypeState(type);
    try {
      window.localStorage.setItem('graphin:map-type', type);
    } catch {
      // Remembering the choice is a convenience only.
    }
  }

  function setShowMap(on) {
    setMapChoice(on ? 'on' : 'off');
    try {
      window.localStorage.setItem(mapKey, on ? 'on' : 'off');
    } catch {
      // Remembering the choice is a convenience only.
    }
  }

  // How big tiles are drawn, from 30% to 150%. It only changes how they look, so crowded tiles can be made small
  // without touching their saved size or place. Remembered for this network on this computer.
  const sizeKey = `graphin:tile-size:${networkId}`;
  const [tilePercent, setTilePercentState] = useState(() => {
    try {
      const saved = Number(window.localStorage.getItem(sizeKey));
      return saved >= 30 && saved <= 150 ? saved : 100;
    } catch {
      return 100;
    }
  });
  const tileScale = tilePercent / 100;

  function setTilePercent(value) {
    setTilePercentState(value);
    try {
      window.localStorage.setItem(sizeKey, String(value));
    } catch {
      // Remembering the choice is a convenience only.
    }
  }

  function toggleGrid() {
    setShowGrid((on) => {
      try {
        window.localStorage.setItem('graphin:grid', on ? 'off' : 'on');
      } catch {
        // Remembering the choice is a convenience only.
      }
      return !on;
    });
  }

  const wrapRef = useRef(null);
  const openTimer = useRef(null);
  const closeTimer = useRef(null);
  const dragging = useRef(false);
  // The edit and trash icons on nodes reach these functions through this ref.
  const actionsRef = useRef({});
  // The tile being edited on the tile itself (opened by a double click), or null.
  const [inlineId, setInlineId] = useState(null);
  // The last click on an item, to tell a double-click from two separate clicks.
  const lastNodeClick = useRef(null);

  // Undo and redo. A change is recorded once the canvas has been still for a moment, so one drag or one typed
  // passage is one step. Undo and redo restore a whole saved state, with the same ids, through the server.
  const history = useRef({ past: [], future: [], committed: null, pending: null, timer: null, skip: false });
  const [, setHistoryTick] = useState(0);
  const bumpHistory = () => setHistoryTick((t) => t + 1);

  function commitPending() {
    const h = history.current;
    const snap = h.pending;
    h.pending = null;
    if (!snap || stateKey(snap) === stateKey(h.committed)) return;
    h.past.push(h.committed);
    if (h.past.length > 50) h.past.shift();
    h.committed = snap;
    h.future = [];
    bumpHistory();
  }

  useEffect(() => {
    if (!loaded) return undefined;
    const h = history.current;
    const snap = canvasState(rfNodes, edges);
    if (h.committed === null || h.skip) {
      h.skip = false;
      h.committed = snap;
      return undefined;
    }
    if (stateKey(snap) === stateKey(h.committed)) {
      h.pending = null;
      return undefined;
    }
    h.pending = snap;
    h.timer = setTimeout(commitPending, 400);
    return () => clearTimeout(h.timer);
  }, [loaded, rfNodes, edges]);

  // Puts a saved state back on the canvas, through the server, and reloads what it now holds.
  async function applyState(state) {
    const h = history.current;
    try {
      closeCard();
      await api.restoreState(networkId, state);
      const graph = await api.graph(networkId);
      h.skip = true;
      setRfNodes(graph.nodes.map(toFlowNode));
      setEdges(graph.edges);
      h.committed = state;
    } catch (e) {
      setError(e.message);
    }
    bumpHistory();
  }

  function undo() {
    const h = history.current;
    clearTimeout(h.timer);
    commitPending();
    if (h.past.length === 0) return;
    const target = h.past.pop();
    h.future.push(h.committed);
    applyState(target);
  }

  function redo() {
    const h = history.current;
    clearTimeout(h.timer);
    commitPending();
    if (h.future.length === 0) return;
    const target = h.future.pop();
    h.past.push(h.committed);
    applyState(target);
  }

  // Ctrl+Z undoes, Ctrl+Y or Ctrl+Shift+Z redoes. While a text box has focus the keys edit the text instead.
  useEffect(() => {
    const onKey = (event) => {
      // A shared network cannot be changed, so there is nothing to undo.
      if (readOnly) return;
      if (event.target instanceof HTMLElement && event.target.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (!(event.ctrlKey || event.metaKey)) return;
      const key = event.key.toLowerCase();
      if (key === 'z' && !event.shiftKey) {
        event.preventDefault();
        undo();
      } else if (key === 'y' || (key === 'z' && event.shiftKey)) {
        event.preventDefault();
        redo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  useEffect(() => {
    (readOnly ? api.sharedGraph(networkId) : api.graph(networkId))
      .then((graph) => {
        setNetworkName(graph.network.name);
        setTagColours(graph.network.tag_colors || {});
        setLayers(graph.network.layers || []);
        setGraphLook(graph.network.style || 'clean');
        // A layer that has been deleted since is no longer switched off.
        const known = new Set((graph.network.layers || []).map((l) => l.id));
        setLayersOff((off) => (off.size && [...off].some((id) => !known.has(id)) ? new Set([...off].filter((id) => known.has(id))) : off));
        setRfNodes(graph.nodes.map(toFlowNode));
        setEdges(graph.edges);
        setLoaded(true);
      })
      .catch((e) => setError(e.message));
    return () => {
      clearTimeout(openTimer.current);
      clearTimeout(closeTimer.current);
    };
  }, [networkId]);

  // Shows changes made elsewhere at once: the browser extension tells this page when it saves to this network, and the
  // page also reloads when its tab is shown again. Nothing is reloaded while a tile is being dragged.
  useEffect(() => {
    if (!loaded || readOnly) return undefined;
    let live = true;
    const refresh = () => {
      if (!live || document.hidden || document.querySelector('.react-flow__node.dragging')) return;
      api
        .graph(networkId)
        .then((graph) => {
          if (!live) return;
          const nodes = graph.nodes.map(toFlowNode);
          // The reload is not a change to undo, so it becomes the state to compare with from now on.
          history.current.skip = true;
          history.current.committed = canvasState(nodes, graph.edges);
          setRfNodes(nodes);
          setEdges(graph.edges);
        })
        .catch(() => {});
    };
    const onMessage = (event) => {
      const data = event.data;
      if (event.source === window && event.origin === window.location.origin && data?.source === 'graphin-save' && data.networkId === networkId) {
        refresh();
      }
    };
    const onVisible = () => {
      if (!document.hidden) refresh();
    };
    window.addEventListener('message', onMessage);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      live = false;
      window.removeEventListener('message', onMessage);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [networkId, loaded]);

  // Escape closes the card and the open menus.
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') {
        closeCard();
        setEdgeCard(null);
        setLayoutOpen(false);
        setTagPanelOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const titles = useMemo(() => new Map(rfNodes.map((n) => [n.id, n.data.node.title])), [rfNodes]);
  const activeNode = card ? rfNodes.find((n) => n.id === card.id)?.data.node : null;
  const relationships = useMemo(() => [...new Set(edges.map((e) => e.relationship))].sort(), [edges]);
  const allTags = useMemo(() => collectTags(rfNodes.map((n) => n.data.node), edges), [rfNodes, edges]);
  const tagNames = useMemo(() => allTags.map((t) => t.tag), [allTags]);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return null;
    const hit = (value) => value && value.toLowerCase().includes(q);
    return new Set(
      rfNodes
        .filter(({ data: { node } }) => hit(node.title) || hit(node.url) || (node.references || []).some((r) => hit(r.url) || hit(r.title)) || hit(node.commentary) || (node.tags || []).some(hit))
        .map((n) => n.id)
    );
  }, [query, rfNodes]);

  // Nodes linked to the selected node, up to the chosen number of links away. Null shows everything.
  const adjacency = useMemo(() => {
    const map = new Map();
    const link = (a, b) => map.set(a, [...(map.get(a) || []), b]);
    for (const e of edges) {
      link(e.source_id, e.target_id);
      link(e.target_id, e.source_id);
    }
    return map;
  }, [edges]);

  const visibleIds = useMemo(() => {
    if (scope === 'all' || !selectedId) return null;
    const seen = new Set([selectedId]);
    let frontier = [selectedId];
    for (let step = 0; step < Number(scope); step += 1) {
      const next = [];
      for (const id of frontier) {
        for (const other of adjacency.get(id) || []) {
          if (!seen.has(other)) {
            seen.add(other);
            next.push(other);
          }
        }
      }
      frontier = next;
    }
    return seen;
  }, [scope, selectedId, adjacency]);

  // The time slider. Items dated outside the chosen range are hidden; items with no date stay. The scale is
  // remembered for this network on this computer. Without a choice, a long span of time starts on a logarithmic scale.
  const years = useMemo(() => {
    const map = new Map();
    for (const n of rfNodes) {
      const year = n.type === 'shape' ? null : parseYear(n.data.node.time);
      if (year != null) map.set(n.id, year);
    }
    return map;
  }, [rfNodes]);
  const yearList = useMemo(() => [...years.values()], [years]);
  const yearMin = yearList.length ? Math.min(...yearList) : 0;
  const yearMax = yearList.length ? Math.max(...yearList) : 0;
  const hasTime = yearList.length >= 2 && yearMax > yearMin;
  const scaleKey = `graphin:time-scale:${networkId}`;
  const [scaleChoice, setScaleChoice] = useState(() => {
    try {
      return window.localStorage.getItem(scaleKey);
    } catch {
      return null;
    }
  });
  const timeScale = scaleChoice || (yearMax - yearMin > 20000 ? 'logarithmic' : 'linear');
  const [timeRange, setTimeRange] = useState([0, 1]);
  // The slider can be closed, which shows everything again. Whether it is open is remembered on this computer.
  const [timeOpen, setTimeOpenState] = useState(() => {
    try {
      return window.localStorage.getItem('graphin:time-open') !== 'no';
    } catch {
      return true;
    }
  });

  function setTimeOpen(open) {
    setTimeOpenState(open);
    if (!open) setTimeRange([0, 1]);
    try {
      window.localStorage.setItem('graphin:time-open', open ? 'yes' : 'no');
    } catch {
      // Remembering the choice is a convenience only.
    }
  }

  function chooseTimeScale(next) {
    setScaleChoice(next);
    setTimeRange([0, 1]);
    try {
      window.localStorage.setItem(scaleKey, next);
    } catch {
      // Remembering the choice is a convenience only.
    }
  }

  // The items on show: those the focus view includes, and those dated inside the time range.
  const layerHide = useMemo(() => layerHidden(rfNodes, layers, layersOff, otherOff), [rfNodes, layers, layersOff, otherOff]);
  const shownIds = useMemo(() => {
    const timed = hasTime && (timeRange[0] > 0 || timeRange[1] < 1);
    const tagged = tagFilter.size > 0;
    if (!visibleIds && !timed && !tagged && !layerHide) return null;
    // With tags ticked, the tiles that carry one stay, and so do both ends of every link that carries one.
    let byTag = null;
    if (tagged) {
      byTag = new Set();
      for (const n of rfNodes) if (n.type === 'link' && matchesTags(n.data.node.tags, tagFilter, tagMatch)) byTag.add(n.id);
      for (const e of edges) {
        if (!matchesTags(e.tags, tagFilter, tagMatch)) continue;
        byTag.add(e.source_id);
        byTag.add(e.target_id);
      }
    }
    const shown = new Set();
    for (const n of rfNodes) {
      if (visibleIds && !visibleIds.has(n.id)) continue;
      if (layerHide && layerHide.has(n.id)) continue;
      if (byTag && n.type === 'link' && !byTag.has(n.id)) continue;
      const year = years.get(n.id);
      if (timed && year != null) {
        const position = toPosition(timeScale, year, yearMin, yearMax);
        if (position < timeRange[0] - 1e-9 || position > timeRange[1] + 1e-9) continue;
      }
      shown.add(n.id);
    }
    return shown;
  }, [rfNodes, edges, visibleIds, years, hasTime, timeRange, timeScale, yearMin, yearMax, tagFilter, tagMatch, layerHide]);

  // Fit shows every tile on show. Shapes are frames around tiles, so they do not decide the view, and a time range
  // that hides most tiles brings the view in on the rest.
  function fitShown() {
    const tiles = rfNodes.filter((n) => n.type !== 'shape' && (!shownIds || shownIds.has(n.id))).map((n) => ({ id: n.id }));
    fitView({ nodes: tiles.length > 0 ? tiles : undefined, padding: 0.2, duration: 400 });
  }

  // On the map, a pin marks the true place of every item that has one. A tile may sit a little away from its place so
  // that tiles do not cover each other; a line joins it to its pin.
  const pins = useMemo(() => {
    if (!showMap) return [];
    return rfNodes
      .filter((n) => n.data.node.latitude != null && n.data.node.longitude != null && (!shownIds || shownIds.has(n.id)))
      .map((n) => ({
        id: n.id,
        lat: n.data.node.latitude,
        lon: n.data.node.longitude,
        cx: n.position.x + ((n.data.node.width ?? 230) * tileScale) / 2,
        cy: n.position.y + ((n.data.node.height ?? 130) * tileScale) / 2,
        color: n.data.node.style?.stroke || '#334155',
      }));
  }, [showMap, rfNodes, shownIds, tileScale]);


  // Opens at a readable zoom, centred on the graph. A focused view fits the nodes it shows.
  // Fit (in the toolbar) shows everything.
  useEffect(() => {
    if (!loaded) return;
    const timer = setTimeout(() => {
      if (visibleIds) {
        fitView({ nodes: [...visibleIds].map((id) => ({ id })), padding: 0.25, duration: 400, maxZoom: 1 });
      } else {
        fitView({ padding: 0.2, minZoom: 0.6, duration: 400 });
      }
    }, 50);
    return () => clearTimeout(timer);
  }, [loaded, visibleIds, fitView]);

  const displayNodes = useMemo(
    () =>
      rfNodes
        .filter((n) => !shownIds || shownIds.has(n.id))
        .map((n) => ({
          ...n,
          // Shapes sit behind the tiles and the map behind the shapes.
          zIndex: n.type === 'shape' ? -5 : 1,
          width: n.data.node.width != null && n.type === 'link' ? n.data.node.width * tileScale : (n.data.node.width ?? undefined),
          height: n.type === 'shape' ? (n.data.node.height ?? undefined) : undefined,
          data: {
            ...n.data,
            dim: matches !== null && !matches.has(n.id),
            tagColours,
            tagMode,
            sketchy,
            // The colours its layers give it (line and shade), over the tag colour.
            layerLook: n.type === 'shape' || n.type === 'text' ? null : layerLook(n.data.node.tags, layers),
            editing: n.id === inlineId,
            // On a shared network a tile can only be opened and read: the tools that change it are not offered.
            readOnly,
            actions: readOnly
              ? { maximize: (id) => actionsRef.current.maximize(id) }
              : {
                  resizeTile,
                  styleShape,
                  saveText,
                  edit: (id) => actionsRef.current.edit(id),
                  saveInline: (id, fields) => actionsRef.current.saveInline(id, fields),
                  closeInline: () => setInlineId(null),
                  maximize: (id) => actionsRef.current.maximize(id),
                  remove: (id) => actionsRef.current.remove(id),
                },
          },
        })),
    [rfNodes, matches, shownIds, tileScale, tagColours, tagMode, readOnly, layers, sketchy, inlineId]
  );

  // The middle of every item, to pick the side each arrow leaves and arrives on.
  const centres = useMemo(
    () =>
      new Map(
        rfNodes.map((n) => {
          const node = n.data.node;
          const measured = getNode(n.id)?.measured;
          const width = node.width ?? measured?.width ?? 230;
          const height = node.height ?? measured?.height ?? 130;
          return [n.id, { x: n.position.x + width / 2, y: n.position.y + height / 2 }];
        })
      ),
    [rfNodes]
  );

  // What the link's label does when it is held and dragged (see BendEdge). The functions are kept in a ref so the
  // object handed to every link stays the same between renders.
  const edgeHandlers = useRef({});
  edgeHandlers.current = {
    // Moves a point of the link's line while it is dragged. It is saved when the drag ends.
    // On a shared network the lines can be bent too, but only on this screen (see updateEdgeStyle).
    move: (id, pts) => setEdges((es) => es.map((e) => (e.id === id ? { ...e, style: withPts(e.style, pts) } : e))),
    commit: (id, pts) => updateEdgeStyle(id, withPts(edges.find((e) => e.id === id)?.style, pts)),
    reset: (id) => updateEdgeStyle(id, withoutBend(edges.find((e) => e.id === id)?.style)),
    click: (event, id) => onEdgeClick(event, { id }),
  };
  const edgeActions = useMemo(
    () => ({
      move: (...a) => edgeHandlers.current.move(...a),
      commit: (...a) => edgeHandlers.current.commit(...a),
      reset: (...a) => edgeHandlers.current.reset(...a),
      click: (...a) => edgeHandlers.current.click(...a),
    }),
    []
  );

  const displayEdges = useMemo(() => {
    const shown = edges
      .filter((e) => filter === 'ALL' || e.relationship === filter)
      .filter((e) => !shownIds || (shownIds.has(e.source_id) && shownIds.has(e.target_id)));
    // Every relationship between the same two items (in either direction) is drawn as one line. The line takes its shape,
    // colour and arrows from the oldest of them; each relationship is written on its own line of the label.
    const groups = new Map();
    for (const e of shown) {
      const key = e.source_id < e.target_id ? `${e.source_id}|${e.target_id}` : `${e.target_id}|${e.source_id}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(e);
    }
    return [...groups.values()].map((group) => {
      const first = group[0];
      // The line's own colour and weight. The default line is used where none is set.
      const tagTint = tagMode !== 'off' && first.tags?.length > 0 ? tagColour(first.tags[0], tagColours) : null;
      const stroke = tagTint || first.style?.stroke || EDGE_COLOR;
      const width = first.style?.width || 2.5;
      return {
        id: first.id,
        source: first.source_id,
        target: first.target_id,
        ...sidesBetween(centres.get(first.source_id), centres.get(first.target_id)),
        type: 'bend',
        data: {
          lines: group.map((e) => ({
            id: e.id,
            text: e.relationship.replace(/_/g, ' ').toLowerCase(),
            // Written the other way round from the line's own direction, so it gets a mark.
            reversed: e.source_id !== first.source_id,
            tags: e.tags || [],
          })),
          pts: ptsOf(first.style),
          active: group.some((e) => edgeCard?.id === e.id),
          twoWay: group.some((e) => e.is_bidirectional),
          tagColours,
          sketchy,
          actions: edgeActions,
        },
        style: { stroke, strokeWidth: width },
        className: 'graph-edge',
      };
    });
  }, [edges, filter, shownIds, centres, edgeActions, tagColours, tagMode, edgeCard, sketchy]);

  // The link whose style card is open, read from the current list so the card shows saved values.
  const activeEdge = edgeCard ? edges.find((e) => e.id === edgeCard.id) : null;

  const relationshipOptions = relationships;

  // ---- Card: opens beside a node on hover, pins on click, closes when the pointer leaves.

  function clearTimers() {
    clearTimeout(openTimer.current);
    clearTimeout(closeTimer.current);
  }

  // ---- Tags: filtering, colours, and changing a tag everywhere.

  function toggleTag(tag) {
    setTagFilter((chosen) => {
      const next = new Set(chosen);
      if (next.has(tag)) next.delete(tag);
      else next.add(tag);
      return next;
    });
  }

  // Layers are saved with the network. Switching them on and off is only for this screen.
  function saveLayers(next) {
    setLayers(next);
    const ids = new Set(next.map((l) => l.id));
    setLayersOff((off) => new Set([...off].filter((id) => ids.has(id))));
    if (readOnly) return;
    api.setLayers(networkId, next).catch((e) => setError(e.message));
  }
  const toggleLayer = (id) =>
    setLayersOff((off) => {
      const next = new Set(off);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  // Select all shows every layer; clearing it hides them all, and then the reader ticks the ones to see.
  const setAllLayers = (on) => {
    setLayersOff(on ? new Set() : new Set(layers.map((l) => l.id)));
    setOtherOff(!on);
  };

  async function chooseTagColour(tag, colour) {
    const next = { ...tagColours, [tag]: colour };
    setTagColours(next);
    // On a shared network the colours change on this screen only.
    if (readOnly) return;
    try {
      await api.setTagColours(networkId, next);
    } catch (e) {
      setError(e.message);
    }
  }

  // Renames a tag on every tile and link that carries it. Renaming it to a tag already in use merges the two. A null
  // name removes the tag everywhere.
  async function retag(from, to) {
    if (readOnly) return;
    const swap = (tags) => {
      const out = [];
      for (const tag of tags || []) {
        const next = tag === from ? to : tag;
        if (next && !out.includes(next)) out.push(next);
      }
      return out;
    };
    try {
      for (const n of rfNodes.filter((m) => (m.data.node.tags || []).includes(from))) {
        const updated = await api.updateNode(n.id, { tags: swap(n.data.node.tags) });
        setRfNodes((ns) => ns.map((m) => (m.id === n.id ? { ...m, data: { ...m.data, node: { ...m.data.node, tags: updated.tags } } } : m)));
      }
      for (const e of edges.filter((x) => (x.tags || []).includes(from))) {
        const updated = await api.updateEdge(e.id, { tags: swap(e.tags) });
        setEdges((es) => es.map((x) => (x.id === e.id ? { ...x, tags: updated.tags } : x)));
      }
      setTagFilter((chosen) => {
        if (!chosen.has(from)) return chosen;
        const next = new Set(chosen);
        next.delete(from);
        if (to) next.add(to);
        return next;
      });
      if (tagColours[from]) {
        const { [from]: colour, ...rest } = tagColours;
        const next = to && !rest[to] ? { ...rest, [to]: colour } : rest;
        setTagColours(next);
        await api.setTagColours(networkId, next);
      }
    } catch (e) {
      setError(e.message);
    }
  }

  // Renames the network from the title bar.
  async function renameNetwork(next) {
    setRenamingNetwork(false);
    try {
      const updated = await api.renameNetwork(networkId, next);
      setNetworkName(updated.name);
    } catch (e) {
      setError(e.message);
    }
  }

  function closeCard() {
    clearTimers();
    setCard(null);
    setCardMode('preview');
  }

  // Closes an unpinned card after a pause. A pinned card stays until it is closed.
  function scheduleClose() {
    clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => setCard((c) => (c && !c.pinned ? null : c)), CLOSE_DELAY);
  }

  function cardEnter() {
    clearTimeout(closeTimer.current);
  }

  function onNodeMouseLeave() {
    clearTimeout(openTimer.current);
    scheduleClose();
  }

  // A click selects a tile. Its Edit icon opens the card, so a click does not open one.
  function onNodeClick(event, node) {
    if (drawingRef.current) {
      drawClick(event);
      return;
    }
    // While placing, a click on a tile puts the new item there, as a click on empty canvas does.
    if (addType) {
      const at = screenToFlowPosition({ x: event.clientX, y: event.clientY });
      setAddType(null);
      addPlaceholder(addType, at);
      return;
    }
    if (painting) {
      paintNode(node);
      return;
    }
    // Two quick clicks on the same item open its edit card. The item's own controls keep their clicks.
    const previous = lastNodeClick.current;
    const now = Date.now();
    lastNodeClick.current = { id: node.id, at: now };
    const ownControl = event.target?.closest?.('.text-node, .page-badge, .node-tools, .react-flow__handle, .inline-editor, a, button');
    if (previous?.id === node.id && now - previous.at < 400 && node.type !== 'text' && node.type !== 'shape' && !ownControl) {
      lastNodeClick.current = null;
      if (readOnly) openEditCard(node.id);
      else openInline(node);
      return;
    }
    // The clicked item is the only one selected: whatever was selected before is released.
    setRfNodes((ns) => ns.map((n) => (n.selected === (n.id === node.id) ? n : { ...n, selected: n.id === node.id })));
    setSelectedId(node.id);
    growTileForText(node);
  }

  // Format painter. The first click copies the look of a tile or a line. Clicks on other tiles, or other lines, then
  // give them that look, until Esc is pressed.
  function paintNode(node) {
    if (painting === 'source') {
      setPainting({ kind: 'tile', style: node.data.node.style ?? null, shape: node.data.node.shape || 'rect' });
      return;
    }
    if (painting.kind !== 'tile') return;
    // The shape is taken too. A shape change keeps the tile's centre.
    if ((node.data.node.shape || 'rect') !== painting.shape) changeShape(node.id, painting.shape);
    updateNodeStyle(node.id, painting.style);
  }

  // The click gives the canvas edge; its saved style is read from the link list.
  function paintEdge(canvasEdge) {
    if (painting === 'source') {
      const saved = edges.find((e) => e.id === canvasEdge.id);
      setPainting({ kind: 'edge', style: withoutBend(saved?.style) });
      return;
    }
    // Colour and weight are painted; the link keeps its own bend.
    if (painting.kind === 'edge') updateEdgeStyle(canvasEdge.id, withBend(edges.find((e) => e.id === canvasEdge.id)?.style, painting.style));
  }

  async function updateNodeStyle(id, style) {
    try {
      const updated = await api.updateNode(id, { style });
      setRfNodes((ns) =>
        ns.map((n) => (n.id === id ? { ...n, data: { ...n.data, node: { ...n.data.node, style: updated.style } } } : n))
      );
    } catch (e) {
      setError(e.message);
    }
  }

  async function updateEdgeStyle(id, style) {
    // A reader of a shared link can reshape lines for the session; nothing is sent to the server.
    if (readOnly) {
      setEdges((es) => es.map((e) => (e.id === id ? { ...e, style } : e)));
      return;
    }
    try {
      const updated = await api.updateEdge(id, { style });
      setEdges((es) => es.map((e) => (e.id === id ? { ...e, style: updated.style } : e)));
    } catch (e) {
      setError(e.message);
    }
  }

  // One click while drawing a shape: it fixes a corner, the centre or an edge point, or closes a polygon.
  function drawClick(event) {
    const d = drawingRef.current;
    const at = screenToFlowPosition({ x: event.clientX, y: event.clientY });
    const near = (p) => {
      const s = flowToScreenPosition(p);
      return Math.hypot(s.x - event.clientX, s.y - event.clientY) < 12;
    };
    if (d.kind === 'polygon') {
      const last = d.points[d.points.length - 1];
      // A click on the first corner, or a second click on the last one (a double-click), closes the shape.
      if (d.points.length >= 3 && (near(d.points[0]) || near(last))) {
        finishDrawing(d);
        return;
      }
      if (last && near(last)) return;
      setDrawing({ ...d, points: [...d.points, at] });
      return;
    }
    if (d.points.length === 0) {
      setDrawing({ ...d, points: [at] });
      return;
    }
    finishDrawing({ ...d, points: [d.points[0], at] });
  }

  // Creates the shape from what was drawn. A polygon's corners are saved in a 100 by 100 box over its bounds.
  async function finishDrawing(d) {
    setDrawing(null);
    const [a, b] = d.points;
    let box;
    let style = SHAPE_DEFAULTS;
    let shape = d.kind;
    if (d.kind === 'rect') {
      box = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
    } else if (d.kind === 'circle') {
      const r = Math.hypot(a.x - b.x, a.y - b.y);
      box = { x: a.x - r, y: a.y - r, width: 2 * r, height: 2 * r };
    } else {
      if (d.points.length < 3) return;
      const xs = d.points.map((p) => p.x);
      const ys = d.points.map((p) => p.y);
      const x = Math.min(...xs);
      const y = Math.min(...ys);
      const width = Math.max(...xs) - x;
      const height = Math.max(...ys) - y;
      box = { x, y, width, height };
      const pct = (v, origin, size) => (size > 0 ? Math.round(((v - origin) / size) * 10000) / 100 : 50);
      style = { ...SHAPE_DEFAULTS, points: d.points.map((p) => `${pct(p.x, x, width)},${pct(p.y, y, height)}`).join(' ') };
      shape = 'polygon';
    }
    if (box.width < 10 || box.height < 10) return;
    try {
      const node = await api.createNode(networkId, { type: 'shape', title: PLACEHOLDER_TITLE.shape, ...box, shape, style });
      setRfNodes((ns) => [...ns, toFlowNode(node)]);
    } catch (e) {
      setError(e.message);
    }
  }

  function chooseAdd(type) {
    setDrawing(null);
    setAddType(null);
    setShapeMenu(false);
    if (type === 'shape') setShapeMenu(true);
    else setAddType(type);
  }

  function startDrawing(kind) {
    setShapeMenu(false);
    setDrawing({ kind, points: [] });
  }

  function onPaneClick(event) {
    if (drawingRef.current) {
      drawClick(event);
      return;
    }
    setShapeMenu(false);
    if (addType) {
      const at = screenToFlowPosition({ x: event.clientX, y: event.clientY });
      setAddType(null);
      addPlaceholder(addType, at);
      return;
    }
    closeCard();
    setEdgeCard(null);
  }

  // Puts a new item of the chosen kind where the user clicked. Its title and details come later, from its edit icon.
  async function addPlaceholder(type, at) {
    try {
      const node = await api.createNode(networkId, { type, title: PLACEHOLDER_TITLE[type], x: at.x - 115, y: at.y - 40 });
      setRfNodes((ns) => [...ns, toFlowNode(node)]);
    } catch (e) {
      setError(e.message);
    }
  }

  // Clicking a link opens a small card to change its colour and weight, beside the click.
  function onEdgeClick(event, edge) {
    if (readOnly) return;
    if (painting) {
      paintEdge(edge);
      return;
    }
    closeCard();
    setEdgeCard({
      id: edge.id,
      left: Math.max(8, Math.min(event.clientX + 12, window.innerWidth - 340)),
      top: Math.max(8, Math.min(event.clientY + 12, window.innerHeight - 220)),
    });
  }

  function savedEdge(updated) {
    setEdges((es) => es.map((e) => (e.id === updated.id ? { ...e, ...updated } : e)));
  }

  // Deleting a relationship moves the card to another relationship between the same two items, if there is one.
  function deletedEdge(id) {
    const gone = edges.find((e) => e.id === id);
    const rest = edges.filter((e) => e.id !== id);
    setEdges(rest);
    const sibling = gone && rest.find((e) => samePair(e, gone));
    setEdgeCard((c) => (sibling && c ? { ...c, id: sibling.id } : null));
  }

  // Edit is for changing the link, so it pins the card.
  function changeCardMode(mode) {
    setCardMode(mode);
    if (mode === 'edit' && card) {
      setCard({ ...card, pinned: true });
    }
  }

  function openNode(id) {
    const el = document.querySelector(`.react-flow__node[data-id="${id}"]`);
    if (!el) return;
    clearTimers();
    setCard({ id, ...placeBeside(el.getBoundingClientRect()), pinned: true });
    setCardMode('preview');
    setSelectedId(id);
  }

  // Moving the canvas or dragging a node closes the card, as NeuLexi's preview closes on scroll.
  function onMoveStart() {
    if (card) closeCard();
  }

  function onNodeDragStart() {
    dragging.current = true;
    closeCard();
  }

  // When a drag ends, every item that moved is saved. Dragging several selected items moves them together.
  function onNodeDragStop(_, node, dragged) {
    dragging.current = false;
    const moved = dragged && dragged.length > 0 ? dragged : [node];
    savePositions(moved.map((n) => ({ id: n.id, x: n.position.x, y: n.position.y })));
  }

  function savePositions(items) {
    // Readers of a shared link can move things around, but only on their own screen.
    if (readOnly) return;
    api.savePositions(networkId, items).catch((e) => setError(e.message));
  }

  // Arranges the whole network with the chosen layout. A link between two items pulls them together.
  function applyLayout(kind) {
    setLayoutOpen(false);
    if (kind === 'geo') setShowMap(true);
    // Shapes are frames the user drew, so a layout leaves them where they are.
    const units = rfNodes.filter((n) => n.type !== 'shape').map((n) => {
      const node = n.data.node;
      const measured = getNode(n.id)?.measured;
      return {
        id: n.id,
        width: node.width ?? measured?.width ?? 220,
        height: node.height ?? measured?.height ?? 120,
        lat: node.latitude,
        lon: node.longitude,
        year: parseYear(node.time),
      };
    });
    const links = edges.map((e) => [e.source_id, e.target_id]);
    const centres = computeLayout(kind, units, links, { compactness: compactness / 100, timeScale });

    const moved = new Map();
    for (const unit of units) {
      const centre = centres.get(unit.id);
      if (centre) moved.set(unit.id, { x: centre.x - unit.width / 2, y: centre.y - unit.height / 2 });
    }
    if (moved.size === 0) return;
    setRfNodes((ns) => ns.map((n) => (moved.has(n.id) ? { ...n, position: moved.get(n.id) } : n)));
    savePositions([...moved].map(([id, p]) => ({ id, x: p.x, y: p.y })));
    setTimeout(() => fitView({ padding: 0.2, duration: 400 }), 50);
  }

  // A tile selected while the view is zoomed in grows to a comfortable width, so its whole text shows. Its height
  // follows the text. Circles keep their size.
  function growTileForText(node) {
    const item = node.data.node;
    if (item.type === 'text' || item.type === 'shape' || (layerLook(item.tags, layers)?.shape || item.shape) === 'circle') return;
    if (getViewport().zoom < 1) return;
    const current = item.width ?? getNode(node.id)?.measured?.width ?? 220;
    const width = Math.max(current, 320);
    if (width === item.width) return;
    setRfNodes((ns) => ns.map((n) => (n.id === node.id ? { ...n, data: { ...n.data, node: { ...n.data.node, width } } } : n)));
    savePositions([{ id: node.id, x: node.position.x, y: node.position.y, width }]);
  }

  // Saves the text written on a canvas text item. The text is the item's commentary.
  async function saveText(id, text) {
    try {
      const updated = await api.updateNode(id, { commentary: text });
      setRfNodes((ns) =>
        ns.map((n) => (n.id === id ? { ...n, data: { ...n.data, node: { ...n.data.node, commentary: updated.commentary } } } : n))
      );
    } catch (e) {
      setError(e.message);
    }
  }

  // Resizes a tile from one of its edges. Its stored size is what it keeps.
  function resizeTile(id, drawn, final) {
    const found = rfNodes.find((n) => n.id === id);
    const scale = found?.type === 'link' ? tileScale : 1;
    const box = { x: drawn.x, y: drawn.y, width: drawn.width / scale, height: drawn.height / scale };
    setRfNodes((ns) =>
      ns.map((n) =>
        n.id === id
          ? { ...n, position: { x: box.x, y: box.y }, data: { ...n.data, node: { ...n.data.node, x: box.x, y: box.y, width: box.width, height: box.height } } }
          : n
      )
    );
    if (final) {
      savePositions([{ id, x: box.x, y: box.y, width: box.width, height: box.height }]);
    }
  }

  // Changes a canvas shape's look, its label or its shape. The screen updates at once; the change is saved a moment
  // after the last one, so dragging a slider or a colour picker sends one request.
  const shapeSaves = useRef({});
  function styleShape(id, patch) {
    const found = rfNodes.find((n) => n.id === id);
    if (!found) return;
    let size = null;
    if (patch.shape === 'circle') {
      const side = Math.min(found.data.node.width ?? 420, found.data.node.height ?? 300);
      size = { width: side, height: side };
    }
    setRfNodes((ns) => ns.map((n) => (n.id === id ? { ...n, data: { ...n.data, node: { ...n.data.node, ...patch, ...size } } } : n)));
    const pending = shapeSaves.current[id] ?? { patch: {}, timer: null };
    clearTimeout(pending.timer);
    pending.patch = { ...pending.patch, ...patch };
    pending.timer = setTimeout(() => {
      const send = pending.patch;
      delete shapeSaves.current[id];
      api.updateNode(id, send).catch((e) => setError(e.message));
      if (size) savePositions([{ id, x: found.position.x, y: found.position.y, ...size }]);
    }, 400);
    shapeSaves.current[id] = pending;
  }

  // Changes a tile's shape in place. A circle takes the smaller side of the tile; other shapes keep its size.
  async function changeShape(id, shape) {
    const found = rfNodes.find((n) => n.id === id);
    if (!found) return;
    // A tile has no stored size until it is resized, so its size is the one it is drawn at.
    const tile = {
      x: found.position.x,
      y: found.position.y,
      width: found.data.node.width ?? (getNode(id)?.measured?.width ?? 230 * tileScale) / tileScale,
      height: found.data.node.height ?? (getNode(id)?.measured?.height ?? 130 * tileScale) / tileScale,
    };
    const box = convertShape(tile, shape);
    try {
      const updated = await api.updateNode(id, { shape });
      setRfNodes((ns) =>
        ns.map((n) =>
          n.id === id ? { ...n, position: { x: box.x, y: box.y }, data: { ...n.data, node: { ...n.data.node, ...updated, ...box } } } : n
        )
      );
      savePositions([{ id, x: box.x, y: box.y, width: box.width, height: box.height }]);
    } catch (e) {
      setError(e.message);
    }
  }

  // Opens the card for a node in Edit mode, beside it. The edit icon uses this.
  function openEditCard(id) {
    const el = document.querySelector(`.react-flow__node[data-id="${id}"]`);
    if (!el) return;
    clearTimers();
    setCard({ id, ...placeBeside(el.getBoundingClientRect()), pinned: true });
    setCardMode('edit');
    setSelectedId(id);
  }

  // The icons on nodes call these through actionsRef, so they always reach the current functions.
  // The relationships of a tile: the ones going out from it and the ones coming in to it, each with the tile at the other end.
  function relationsOf(id) {
    return edges
      .filter((e) => e.source_id === id || e.target_id === id)
      .map((e) => {
        const outgoing = e.source_id === id;
        const other = rfNodes.find((n) => n.id === (outgoing ? e.target_id : e.source_id))?.data.node;
        const isTile = other && other.type !== 'shape' && other.type !== 'text';
        return isTile ? { id: e.id, relationship: e.relationship, twoWay: Boolean(e.is_bidirectional), outgoing, other } : null;
      })
      .filter(Boolean);
  }

  // Enlarges a tile to fill the canvas.
  function openMaximized(id) {
    closeCard();
    setEdgeCard(null);
    setMaximized({ id });
  }
  tilesRef.current = rfNodes.map((n) => n.data.node);
  openMaximizedRef.current = openMaximized;

  // Starts editing a tile in place. Zoomed far out or far in, the view first comes to 100%, to read what is typed.
  function openInline(node) {
    closeCard();
    setInlineId(node.id);
    setSelectedId(node.id);
    if (getZoom() < 0.8 || getZoom() > 1.4) {
      const width = node.measured?.width ?? 230;
      setCenter(node.position.x + width / 2, node.position.y + 220, { zoom: 1, duration: 300 });
    }
  }

  actionsRef.current = {
    edit: (id) => {
      setInlineId(null);
      openEditCard(id);
    },
    saveInline: async (id, fields) => replaceNode(await api.updateNode(id, fields)),
    maximize: openMaximized,
    remove: (id) => {
      const node = rfNodes.find((n) => n.id === id)?.data.node;
      if (node) deleteNode(node);
    },
  };

  // Links the server made from the wiki links in a tile's text, so their arrows show at once.
  function addEdges(list) {
    if (!list?.length) return;
    setEdges((es) => {
      const known = new Set(es.map((e) => e.id));
      return [...es, ...list.filter((e) => !known.has(e.id))];
    });
  }

  function replaceNode(updated) {
    const { new_edges: newEdges, removed_edge_ids: removedIds, ...fields } = updated;
    addEdges(newEdges);
    // Arrows that a wiki link made and the text no longer asks for are gone.
    if (removedIds?.length) {
      const gone = new Set(removedIds);
      setEdges((es) => es.filter((e) => !gone.has(e.id)));
      setEdgeCard((card) => (card && gone.has(card.id) ? null : card));
    }
    setRfNodes((ns) =>
      ns.map((n) => (n.id === fields.id ? { ...n, data: { ...n.data, node: { ...n.data.node, ...fields } } } : n))
    );
  }

  function removeNodes(ids) {
    const gone = new Set(ids);
    setRfNodes((ns) => ns.filter((n) => !gone.has(n.id)));
    setEdges((es) => es.filter((e) => !gone.has(e.source_id) && !gone.has(e.target_id)));
    if (card && gone.has(card.id)) closeCard();
    if (gone.has(selectedId)) setSelectedId(null);
  }

  async function deleteNode(node) {
    const message = `Delete "${node.title}" and its relationships?`;
    if (!window.confirm(message)) return;
    try {
      await api.deleteNode(node.id);
      removeNodes([node.id]);
    } catch (e) {
      setError(e.message);
    }
  }

  async function deleteEdge(edge) {
    try {
      await api.deleteEdge(edge.id);
      setEdges((es) => es.filter((e) => e.id !== edge.id));
    } catch (e) {
      setError(e.message);
    }
  }

  // Dragging a handle from one node to another asks how they are related before any link is saved.
  function onConnect(connection) {
    const source = rfNodes.find((n) => n.id === connection.source)?.data.node;
    const target = rfNodes.find((n) => n.id === connection.target)?.data.node;
    if (!source || !target || source.id === target.id) return;
    setPending({ source, target });
  }

  function onConnectEnd() {
    setConnecting(false);
  }

  async function saveRelation({ relationship, direction }) {
    const { source, target } = pending;
    const reversed = direction === 'backward';
    const edge = await api.createEdge(networkId, {
      source_id: reversed ? target.id : source.id,
      target_id: reversed ? source.id : target.id,
      relationship,
      is_bidirectional: direction === 'both',
      // A standard kind of relationship starts with its own colour.
      style: presetFor(relationship) ? { stroke: presetFor(relationship).colour } : undefined,
    });
    setEdges((es) => [...es, edge]);
    setPending(null);
  }

  async function createNodeAt(data, at) {
    try {
      const node = await api.createNode(networkId, { ...data, x: at.x, y: at.y });
      setRfNodes((ns) => [...ns, toFlowNode(node)]);
    } catch (e) {
      setError(e.message);
    }
  }

  // Dropped links become link nodes. Dropped text becomes a note, with the text as its commentary.
  function onDragOver(event) {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  }

  function onDrop(event) {
    event.preventDefault();
    if (readOnly) return;
    const text = event.dataTransfer.getData('text/uri-list') || event.dataTransfer.getData('text/plain');
    if (!text.trim()) return;
    const at = screenToFlowPosition({ x: event.clientX, y: event.clientY });
    const url = asHttpUrl(text);
    if (url) {
      createNodeAt({ url, title: hostFromUrl(url) }, at);
    } else {
      createNodeAt({ title: firstLine(text, 120), commentary: text.trim() }, at);
    }
  }

  // A one-time note on phones (hidden by CSS on larger screens); once dismissed it stays away.
  const [smallNoticeGone, setSmallNoticeGone] = useState(() => {
    try {
      return localStorage.getItem('graphin-small-note') === '1';
    } catch {
      return false;
    }
  });
  function dismissSmallNotice() {
    setSmallNoticeGone(true);
    try {
      localStorage.setItem('graphin-small-note', '1');
    } catch {
      /* private mode: the note simply shows again next time */
    }
  }

  function onSearchKey(event) {
    if (event.key === 'Enter' && matches && matches.size > 0) {
      fitView({ nodes: [{ id: [...matches][0] }], duration: 500, maxZoom: 1.2 });
    }
  }

  return (
    <WikiContext.Provider value={wiki}>
    <div className={`board${embed ? ' embed' : ''}${addType || drawing ? ' placing' : ''}${connecting ? ' connecting' : ''}${painting ? ' painting' : ''}`}>
      <header className="toolbar">
        <a className="back" href="#/">
          {readOnly ? (user ? '← My graphs' : 'Graphin') : '← Networks'}
        </a>
        {renamingNetwork && !readOnly ? (
          <NameEditor name={networkName} className="title-editor" onSave={renameNetwork} onCancel={() => setRenamingNetwork(false)} />
        ) : (
          <h2
            className={`network-title${readOnly ? ' static' : ''}`}
            title={readOnly ? undefined : 'Click to rename'}
            onClick={readOnly ? undefined : () => setRenamingNetwork(true)}
          >
            {networkName}
          </h2>
        )}
        <input
          className="search"
          type="search"
          placeholder="Search titles, links, commentary"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onSearchKey}
        />
        <select value={scope} onChange={(e) => setScope(e.target.value)} aria-label="Show">
          <option value="all">Whole network</option>
          <option value="1">Linked to selected</option>
          <option value="2">Within 2 links of selected</option>
        </select>
        {visibleIds && (
          <span className="muted small hide-small">
            {visibleIds.size} of {rfNodes.length} nodes
          </span>
        )}
        <select value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter by relationship">
          <option value="ALL">All relationships</option>
          {relationshipOptions.map((r) => (
            <option key={r} value={r}>
              {r.replace(/_/g, ' ').toLowerCase()}
            </option>
          ))}
        </select>
        <button className="ghost" onClick={() => setTagPanelOpen((open) => !open)} aria-expanded={tagPanelOpen} title="Tags: code, filter and colour your material">
          Tags{tagFilter.size > 0 ? ` (${tagFilter.size} ticked)` : allTags.length > 0 ? ` (${allTags.length})` : ''}
        </button>
        <button className="ghost" onClick={() => chooseLayerMode(layerMode === 'hidden' ? (smallScreen ? 'auto' : 'pinned') : 'hidden')} aria-pressed={layerMode !== 'hidden'} title="Layers: group tags and switch groups on and off">
          Layers{layersOff.size > 0 || otherOff ? ' (some off)' : layers.length > 0 ? ` (${layers.length})` : ''}
        </button>
        <button className="ghost hide-small" onClick={toggleGrid} aria-pressed={showGrid}>
          Grid: {showGrid ? 'on' : 'off'}
        </button>
<select
          className="hide-small"
          value={look}
          onChange={(e) => chooseLook(e.target.value)}
          aria-label="Style"
          title={readOnly ? 'How the lines and outlines are drawn (for you only)' : 'How the lines and outlines are drawn. Saved with the graph, so a shared graph shows it too.'}
        >
          {STYLES.map((st) => (
            <option key={st.id} value={st.id} title={st.hint}>
              Style: {st.label}
            </option>
          ))}
        </select>
        <button
          className="ghost"
          hidden={readOnly}
          onClick={() => setShowMap(!showMap)}
          aria-pressed={showMap}
          title={placedCount > 0 ? `${placedCount} of ${rfNodes.length} items have a place. ${showMap ? 'Turn the map off.' : 'Turn the map on to see them.'}` : 'No item has a place yet. Add a latitude and longitude in an item\'s card.'}
        >
          Map: {showMap ? 'on' : 'off'}
          {!showMap && placedCount > 0 && <span className="dot" aria-hidden="true" />}
        </button>
        {showMap && (
          <select value={mapType} onChange={(e) => setMapType(e.target.value)} aria-label="Map type" title={MAP_TYPES.find((t) => t.id === mapType)?.hint}>
            {MAP_TYPES.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>
        )}
        <button className="ghost" onClick={fitShown}>
          Fit
        </button>
        <button className="ghost icon-button" hidden={readOnly} onClick={undo} disabled={history.current.past.length === 0} title="Undo (Ctrl+Z)" aria-label="Undo">
          ↶
        </button>
        <button className="ghost icon-button" hidden={readOnly} onClick={redo} disabled={history.current.future.length === 0} title="Redo (Ctrl+Y)" aria-label="Redo">
          ↷
        </button>
        <button
          className="ghost icon-button"
          hidden={readOnly}
          onClick={() => setPainting(painting ? null : 'source')}
          aria-pressed={Boolean(painting)}
          aria-label="Match style"
          title={painting === 'source' ? 'Match from' : painting ? 'Match to' : 'Match style'}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 3s6 7 6 11a6 6 0 0 1-12 0c0-4 6-11 6-11z" />
          </svg>
        </button>
        <div className="layout-menu" hidden={readOnly}>
          <button className="ghost" onClick={() => setLayoutOpen((open) => !open)} aria-expanded={layoutOpen}>
            Layout ▾
          </button>
          {layoutOpen && (
            <ul className="layout-list" role="menu">
              <li className="layout-compact">
                <label>
                  Compactness <output>{compactness}</output>
                  <input
                    type="range"
                    min="0"
                    max="100"
                    value={compactness}
                    onChange={(e) => setCompactness(Number(e.target.value))}
                  />
                </label>
                <span>How tightly Force-directed packs items. Higher pulls them together and limits spread.</span>
              </li>
              {LAYOUTS.map((l) => (
                <li key={l.id}>
                  <button role="menuitem" onClick={() => applyLayout(l.id)}>
                    <strong>{l.label}</strong>
                    <span>{l.hint}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <button className="ghost hide-small" hidden={readOnly} onClick={() => setShowBookmarklet(true)}>
          Bookmarklet
        </button>
        {!readOnly && (
          <button className="ghost" onClick={() => setShareOpen(true)} title="Share this graph as a read-only link">
            Share
          </button>
        )}
        <ThemeToggle />
        {readOnly ? (
          <div className="toolbar-account">
            <span className="muted small hide-small" title="Drag tiles, arrows, labels and text around freely. Nothing is saved.">
              Shared read-only: move things freely, nothing is saved
            </span>
            <button onClick={onCopy} title="Make your own editable copy of this graph">
              Copy to my account
            </button>
          </div>
        ) : (
          user && (
          <div className="toolbar-account">
            <span className="avatar" title={user.email} aria-label={`Signed in as ${user.email}`}>
              {user.email.charAt(0).toUpperCase()}
            </span>
            <button className="ghost" onClick={onLogout}>
              Log out
            </button>
          </div>
          )
        )}
      </header>

      {!readOnly && !smallNoticeGone && (
        <div className="banner small-screen-note" onClick={dismissSmallNotice}>
          Graphin is easiest to edit on a larger screen. On a phone you can still browse, zoom and add notes. <span className="muted">(tap to dismiss)</span>
        </div>
      )}

      {scope !== 'all' && !selectedId && <div className="banner">Click a node to show the links around it.</div>}

      {error && (
        <div className="banner error" role="alert" onClick={() => setError('')}>
          {error} <span className="muted">(click to dismiss)</span>
        </div>
      )}

      <div className="board-body">
      {layerMode !== 'hidden' && (
        <LayerPanel
          mode={layerMode}
          onMode={chooseLayerMode}
          layers={layers}
          off={layersOff}
          otherOff={otherOff}
          tags={allTags}
          items={rfNodes.filter((n) => n.type !== 'shape').map((n) => n.data.node)}
          colours={tagColours}
          readOnly={readOnly}
          onToggle={toggleLayer}
          onToggleOther={() => setOtherOff((v) => !v)}
          onSetAll={setAllLayers}
          onSave={saveLayers}
        />
      )}
      <div className="canvas-wrap" ref={wrapRef} onDragOver={onDragOver} onDrop={onDrop} style={{ '--tile-scale': tileScale }}>
        {!loaded && <p className="muted canvas-msg">Loading…</p>}
        {loaded && rfNodes.length === 0 && (
          <p className="muted canvas-msg">
            Add a web page, PDF, image or note from the toolbar on the right, drop a link or highlighted text here, or use the Bookmarklet on any page.
          </p>
        )}

        <ReactFlow
          nodes={showMap ? [{ ...MAP_NODE, data: { pins, mapType } }, ...displayNodes] : displayNodes}
          edges={displayEdges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodesChange={onNodesChange}
          nodesDraggable
          nodesConnectable={!readOnly}
          onNodeDragStart={onNodeDragStart}
          onNodeDragStop={onNodeDragStop}
          onMoveStart={onMoveStart}
          onConnect={onConnect}
          onConnectStart={() => setConnecting(true)}
          onConnectEnd={onConnectEnd}
          connectionMode="loose"
          elevateNodesOnSelect={false}
          onNodeClick={onNodeClick}
          onNodeMouseLeave={onNodeMouseLeave}
          onPaneClick={onPaneClick}
          onEdgeClick={onEdgeClick}
          deleteKeyCode={null}
          minZoom={0.02}
          maxZoom={1000}
        >
          {showGrid && <Background />}
          <Controls />
          <MiniMap pannable zoomable />
        </ReactFlow>

        {hasTime && !timeOpen && (
          <button className="ghost time-reopen" onClick={() => setTimeOpen(true)} title="Open the time slider">
            Time
          </button>
        )}
        {hasTime && timeOpen && (
          <TimeBar
            years={yearList}
            scale={timeScale}
            onScale={chooseTimeScale}
            range={timeRange}
            onRange={setTimeRange}
            onClose={() => setTimeOpen(false)}
          />
        )}

        <div className="size-bar">
          <label>
            Tile size
            <input type="range" min="30" max="150" step="5" value={tilePercent} onChange={(e) => setTilePercent(Number(e.target.value))} />
            <output>{tilePercent}%</output>
          </label>
          <button className="ghost" onClick={() => setTilePercent(100)} disabled={tilePercent === 100}>
            Reset
          </button>
        </div>

        {!readOnly && <RightToolbar onAdd={chooseAdd} />}

        {readOnly && (
          <a className="made-with" href="https://graphin.org/" target="_blank" rel="noreferrer">
            <span className="made-with-top">Created with <strong>Graphin</strong></span>
            <span className="made-with-cta">Make your own, free →</span>
          </a>
        )}

        {tagPanelOpen && (
          <TagPanel
            tags={allTags}
            colours={tagColours}
            chosen={tagFilter}
            onToggle={toggleTag}
            onClear={() => setTagFilter(new Set())}
            match={tagMatch}
            onMatch={setTagMatch}
            mode={tagMode}
            onMode={setTagMode}
            onColour={chooseTagColour}
            onRename={(from, to) => retag(from, to)}
            onRemove={(tag) => retag(tag, null)}
            onClose={() => setTagPanelOpen(false)}
          />
        )}

        {shapeMenu && (
          <div className="shape-menu" role="menu" aria-label="Shape to draw">
            <span className="rt-title">Draw a</span>
            <button className="ghost" role="menuitem" onClick={() => startDrawing('rect')}>
              Rectangle
            </button>
            <button className="ghost" role="menuitem" onClick={() => startDrawing('circle')}>
              Circle
            </button>
            <button className="ghost" role="menuitem" onClick={() => startDrawing('polygon')}>
              Polygon
            </button>
          </div>
        )}

        {drawing && pointer && (
          <DrawPreview drawing={drawing} pointer={pointer} toScreen={flowToScreenPosition} />
        )}
        {drawing && <div className="placing-hint" role="status">{DRAW_HINT[drawing.kind][Math.min(drawing.points.length, 2)]}</div>}

        {addType && pointer && <PlacePreview type={addType} at={pointer} zoom={getViewport().zoom} />}

        {addType && (
          <div className="placing-hint" role="status">
            Click on the canvas to place the {ITEMS.find((i) => i.type === addType)?.label.toLowerCase()}. Press Esc to cancel.
          </div>
        )}

        {card && activeNode && (
          <NodeCard
            node={activeNode}
            style={{ left: card.left, top: card.top }}
            mode={cardMode}
            onMode={changeCardMode}
            onClose={closeCard}
            edges={edges}
            titles={titles}
            onChange={replaceNode}
            onDelete={deleteNode}
            onDeleteEdge={deleteEdge}
            onOpenNode={openNode}
            onEnter={cardEnter}
            onLeave={scheduleClose}
            onShape={(shape) => changeShape(activeNode.id, shape)}
            allTags={tagNames}
            tagColours={tagColours}
            readOnly={readOnly}
          />
        )}
      </div>
      </div>

      {maximized && rfNodes.find((n) => n.id === maximized.id) && (
        <div className="focus-view" role="dialog" aria-label="Maximized tile">
          <MaximizedTile
            node={rfNodes.find((n) => n.id === maximized.id).data.node}
            relations={relationsOf(maximized.id)}
            onOpenTile={(id) => setMaximized({ id })}
            tagColours={tagColours}
            paintOf={(node) => tilePaint(node, tagColours, tagMode, layers)}
            onEdit={
              readOnly
                ? undefined
                : () => {
                    setMaximized(null);
                    openEditCard(maximized.id);
                  }
            }
            onClose={() => setMaximized(null)}
          />
        </div>
      )}

      {edgeCard && activeEdge && (
        <EdgeCard
          edge={activeEdge}
          pair={edges.filter((e) => samePair(e, activeEdge))}
          onPick={(id) => setEdgeCard((c) => (c ? { ...c, id } : c))}
          titles={titles}
          used={relationships}
          allTags={tagNames}
          tagColours={tagColours}
          style={{ left: edgeCard.left, top: edgeCard.top }}
          onSaved={savedEdge}
          onDeleted={deletedEdge}
          onClose={() => setEdgeCard(null)}
        />
      )}


      {pending && (
        <RelationDialog
          source={pending.source}
          target={pending.target}
          used={relationships}
          existing={edges
            .filter((e) => (e.source_id === pending.source.id && e.target_id === pending.target.id) || (e.source_id === pending.target.id && e.target_id === pending.source.id))
            .map((e) => e.relationship)}
          onCancel={() => setPending(null)}
          onSave={saveRelation}
        />
      )}

      {showBookmarklet && <BookmarkletDialog onClose={() => setShowBookmarklet(false)} />}
      {shareOpen && <ShareDialog networkId={networkId} onClose={() => setShareOpen(false)} />}

      {wikiPreview && (
        <TilePreviewWindow
          className="wiki-preview"
          node={wikiPreview.node}
          rect={wikiPreview.rect}
          tagColours={tagColours}
          paint={tilePaint(wikiPreview.node, tagColours, tagMode, layers)}
          onEnter={() => clearTimeout(wikiTimer.current)}
          onLeave={wiki.hide}
          onClose={() => setWikiPreview(null)}
        />
      )}
    </div>
    </WikiContext.Provider>
  );
}
