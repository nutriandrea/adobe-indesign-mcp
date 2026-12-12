/**
 * Shared ExtendScript helpers injected into every script executed in InDesign.
 *
 * Inspired by Premiere Pro MCP's EXTENDSCRIPT_HELPERS pattern.
 * Eliminates DOM traversal boilerplate across all 22 handlers.
 *
 * Every helper is prefixed with `__` to avoid collisions with InDesign's DOM.
 * These are injected via ScriptExecutor before every script execution.
 */
export const EXTENDSCRIPT_HELPERS = `
// ── InDesign version compatibility (read-only safe) ──
// InDesign 2026 renames ColorModel.PROCESS_RGB / PROCESS_CMYK to ColorModel.PROCESS.
// Enum objects are READ-ONLY in 2026, so we never assign to them; we resolve a
// plain-number constant by READING whichever property exists.
var __PROCESS_COLOR_MODEL = 1886548851;
try {
  if (typeof ColorModel !== 'undefined') {
    if (ColorModel.PROCESS !== undefined) __PROCESS_COLOR_MODEL = ColorModel.PROCESS;
    else if (ColorModel.PROCESS_RGB !== undefined) __PROCESS_COLOR_MODEL = ColorModel.PROCESS_RGB;
  }
} catch (e) {}

// InDesign 2026 renames AnchorPoint.TOP_LEFT -> AnchorPoint.TOP_LEFT_ANCHOR etc.
// Resolve by READING the enum; fall back to known numeric values.
var __ANCHOR_POINT = function (name) {
  var ap = (typeof AnchorPoint !== 'undefined') ? AnchorPoint : {};
  if (ap[name + '_ANCHOR'] !== undefined) return ap[name + '_ANCHOR'];
  if (ap[name] !== undefined) return ap[name];
  var fallback = { TOP_LEFT: 1095660652, TOP_CENTER: 1095660643, TOP_RIGHT: 1095660658, LEFT_CENTER: 1095658595, CENTER: 1095656308, RIGHT_CENTER: 1095660131, BOTTOM_LEFT: 1095656044, BOTTOM_CENTER: 1095656035, BOTTOM_RIGHT: 1095656050 };
  return fallback[name] !== undefined ? fallback[name] : 1095660652;
};

// ── String escaping for safe ExtendScript literal embedding ──
function __escapeJsx(str) {
  return String(str).replace(/\\\\/g, '\\\\\\\\').replace(/"/g, '\\\\"').replace(/\\n/g, '\\\\n').replace(/\\r/g, '\\\\r').replace(/\\t/g, '\\\\t');
}

// ── DOM Navigation: Document ──
function __findDocument(nameOrIndex) {
  var docs = app.documents;
  if (!docs || docs.length === 0) return null;
  if (typeof nameOrIndex === 'undefined' || nameOrIndex === null) return app.activeDocument;
  if (typeof nameOrIndex === 'number') return docs[nameOrIndex] || null;
  for (var i = 0; i < docs.length; i++) {
    if (docs[i].name === nameOrIndex) return docs[i];
  }
  return null;
}

function __getActiveDocument() {
  if (!app.documents || app.documents.length === 0) return null;
  return app.activeDocument;
}

// ── Target document resolution ──
// __TARGET_DOCUMENT_ID is injected by wrapExtendScript: a document name or a
// 0-based index when the caller passed document_id, otherwise null. Every
// document-scoped script resolves its document through __resolveDocument()
// instead of reading app.activeDocument directly, so a call lands on the
// document it named even when another tab is frontmost — or when the front tab
// changes mid-script. With no target this is exactly app.activeDocument, so the
// historical behaviour is preserved bit for bit.
function __openDocumentNames() {
  var names = [];
  for (var i = 0; i < app.documents.length; i++) { names.push(app.documents[i].name); }
  return names.length ? names.join(', ') : '(none)';
}

function __resolveDocument() {
  if (__TARGET_DOCUMENT_ID === null || typeof __TARGET_DOCUMENT_ID === 'undefined') {
    return app.activeDocument;
  }
  var doc = __findDocument(__TARGET_DOCUMENT_ID);
  if (!doc) {
    throw new Error("document_id '" + __TARGET_DOCUMENT_ID + "' is not open. Open documents: " + __openDocumentNames());
  }
  return doc;
}

// ── DOM Navigation: Pages ──
function __findPage(doc, pageNameOrIndex) {
  if (!doc || !doc.pages) return null;
  if (typeof pageNameOrIndex === 'number') return doc.pages[pageNameOrIndex] || null;
  for (var i = 0; i < doc.pages.length; i++) {
    if (doc.pages[i].name === pageNameOrIndex) return doc.pages[i];
  }
  return null;
}

function __getAllPages(doc) {
  if (!doc || !doc.pages) return [];
  var result = [];
  for (var i = 0; i < doc.pages.length; i++) {
    result.push(doc.pages[i]);
  }
  return result;
}

// ── DOM Navigation: Items ──
function __findPageItem(docOrPage, itemIndexOrName) {
  // Use pageItems for a page (direct children), allPageItems for a document (across all pages)
  var items = docOrPage.hasOwnProperty('pages') ? docOrPage.allPageItems : docOrPage.pageItems;
  if (!items) return null;
  if (typeof itemIndexOrName === 'number') return items[itemIndexOrName] || null;
  for (var i = 0; i < items.length; i++) {
    if (items[i].name === itemIndexOrName) return items[i];
  }
  return null;
}

// ── Recursive item walker ──
function __walkItems(parent, callback) {
  if (!parent) return;
  var items = parent.pageItems;
  if (!items) return;
  for (var i = 0; i < items.length; i++) {
    callback(items[i], i);
    if (items[i].pageItems && items[i].pageItems.length > 0) {
      __walkItems(items[i], callback);
    }
  }
}

// ── Collect items by type ──
function __collectItems(parent, typeName) {
  var result = [];
  if (!parent) return result;
  __walkItems(parent, function (item) {
    if (!typeName || item.constructor.name === typeName) {
      result.push(item);
    }
  });
  return result;
}

function __collectTextFrames(parent) {
  if (!parent) return [];
  var result = [];
  var frames = parent.textFrames;
  if (frames) {
    for (var i = 0; i < frames.length; i++) { result.push(frames[i]); }
  }
  return result;
}

function __collectShapes(parent) {
  if (!parent) return [];
  var result = [];
  var rects = parent.rectangles; if (rects) { for (var i = 0; i < rects.length; i++) result.push({ item: rects[i], type: 'rectangle' }); }
  var ellipses = parent.ellipses; if (ellipses) { for (var i = 0; i < ellipses.length; i++) result.push({ item: ellipses[i], type: 'ellipse' }); }
  var polygons = parent.polygons; if (polygons) { for (var i = 0; i < polygons.length; i++) result.push({ item: polygons[i], type: 'polygon' }); }
  var lines = parent.graphicLines; if (lines) { for (var i = 0; i < lines.length; i++) result.push({ item: lines[i], type: 'graphicLine' }); }
  return result;
}

function __collectImages(parent) {
  if (!parent) return [];
  var result = [];
  var images = parent.images;
  if (images) {
    for (var i = 0; i < images.length; i++) { result.push(images[i]); }
  }
  return result;
}

// ── Layer helpers ──
function __findLayer(doc, nameOrIndex) {
  if (!doc || !doc.layers) return null;
  if (typeof nameOrIndex === 'number') return doc.layers[nameOrIndex] || null;
  for (var i = 0; i < doc.layers.length; i++) {
    if (doc.layers[i].name === nameOrIndex) return doc.layers[i];
  }
  return null;
}

// ── Measurement conversion ──
function __mmToPoints(mm) { return mm * 2.834645669291338; }

function __pointsToMm(pt) { return pt / 2.834645669291338; }

function __inchesToPoints(inches) { return inches * 72; }

function __pointsToInches(pt) { return pt / 72; }

function __picasToPoints(picas) { return picas * 12; }

// ── Document info extractor (returns JSON-safe object) ──
function __getDocumentInfo(doc) {
  if (!doc) return null;
  var fp = '';
  try { fp = doc.fullName ? doc.fullName.toString() : ''; } catch (e) {}
  var bleedTop = 0, bleedBottom = 0, bleedLeft = 0, bleedRight = 0;
  try {
    bleedTop = doc.documentPreferences.documentBleedTopOffset;
    bleedBottom = doc.documentPreferences.documentBleedBottomOffset;
    bleedLeft = doc.documentPreferences.documentBleedInsideOrLeftOffset;
    bleedRight = doc.documentPreferences.documentBleedOutsideOrRightOffset;
  } catch (e) {}
  return {
    name: doc.name,
    filePath: fp,
    pages: doc.pages ? doc.pages.length : 0,
    pageWidth: doc.documentPreferences.pageWidth,
    pageHeight: doc.documentPreferences.pageHeight,
    orientation: doc.documentPreferences.pageOrientation,
    facingPages: doc.documentPreferences.facingPages,
    margins: {
      top: doc.marginPreferences.top,
      bottom: doc.marginPreferences.bottom,
      left: doc.marginPreferences.left,
      right: doc.marginPreferences.right
    },
    bleed: { top: bleedTop, bottom: bleedBottom, left: bleedLeft, right: bleedRight },
    units: doc.viewPreferences ? doc.viewPreferences.horizontalMeasurementUnits : '',
    zeroPoint: doc.zeroPoint ? [doc.zeroPoint[0], doc.zeroPoint[1]] : [0, 0]
  };
}

// ── Page info extractor ──
function __getPageInfo(page) {
  if (!page) return null;
  var masterName = '';
  try { masterName = page.appliedMaster ? page.appliedMaster.name : ''; } catch (e) {}
  return {
    index: page.index,
    name: page.name,
    bounds: {
      top: page.bounds[0],
      left: page.bounds[1],
      bottom: page.bounds[2],
      right: page.bounds[3]
    },
    side: page.side,
    masterSpread: masterName,
    label: page.label || ''
  };
}

// ── Item bounds extractor ──
function __getBounds(item) {
  if (!item || !item.geometricBounds) return null;
  return {
    top: item.geometricBounds[0],
    left: item.geometricBounds[1],
    bottom: item.geometricBounds[2],
    right: item.geometricBounds[3]
  };
}

// ── Item info extractor (generic) ──
function __getItemInfo(item) {
  if (!item) return null;
  var fillColor = '', strokeColor = '';
  try { fillColor = item.fillColor ? item.fillColor.name : ''; } catch (e) {}
  try { strokeColor = item.strokeColor ? item.strokeColor.name : ''; } catch (e) {}
  return {
    index: item.index,
    name: item.name || '',
    id: item.id,
    itemType: item.constructor ? item.constructor.name : '',
    bounds: __getBounds(item),
    fillColor: fillColor,
    strokeColor: strokeColor,
    strokeWeight: item.strokeWeight || 0,
    locked: item.locked || false,
    visible: item.visible !== false,
    layer: item.itemLayer ? item.itemLayer.name : ''
  };
}

// ── Script result wrapper ──
function __ok(data) { return JSON.stringify({ ok: true, data: data }); }

// ── Link status ──
// Link.status is a LinkStatus enum, which is a Number. JSON.stringify turns a
// host enum into {}, so every tool that reported link.status returned an empty
// object and told the caller nothing. Map the enum to a word instead.
function __linkStatus(link) {
  if (!link) { return 'embedded'; }
  var status = link.status;
  if (status === LinkStatus.NORMAL) { return 'normal'; }
  if (status === LinkStatus.LINK_OUT_OF_DATE) { return 'link_out_of_date'; }
  if (status === LinkStatus.LINK_MISSING) { return 'link_missing'; }
  if (status === LinkStatus.LINK_EMBEDDED) { return 'embedded'; }
  if (status === LinkStatus.LINK_INACCESSIBLE) { return 'link_inaccessible'; }
  return 'unknown';
}

// ── Embedded links ──
// Link.embedded does not exist, and Link.needed is false for ordinary linked
// files too, so neither can answer "is this embedded?". InDesign marks an
// embedded link with the LINK_EMBEDDED status instead.
function __isEmbedded(link) {
  if (!link) { return false; }
  return link.status === LinkStatus.LINK_EMBEDDED;
}

// ── Font status ──
// Font.status is a FontStatus enum. Font.isValid is true even for a font the
// document cannot find — verified against a document whose font reference was
// rewritten to a family that is not installed — so isValid cannot answer "is
// this font really here?". Status can:
function __fontStatus(font) {
  if (!font) { return 'unknown'; }
  var status;
  try { status = font.status; } catch (e) { return 'unknown'; }
  if (status === FontStatus.INSTALLED) { return 'installed'; }
  if (status === FontStatus.NOT_AVAILABLE) { return 'not_available'; }
  if (status === FontStatus.FAUXED) { return 'fauxed'; }
  if (status === FontStatus.SUBSTITUTED) { return 'substituted'; }
  return 'unknown';
}

// ── Where a paragraph sits ──
// The page is the difference between "40 overrides" and something a person can
// walk to. Paragraphs inside a table cell have no parentTextFrames, so this
// asks defensively and reports null rather than throwing.
function __paragraphSample(para) {
  var page = null;
  try {
    if (para.parentTextFrames.length > 0 && para.parentTextFrames[0].parentPage) {
      page = String(para.parentTextFrames[0].parentPage.name);
    }
  } catch (e) { page = null; }
  var text = '';
  try { text = String(para.contents); } catch (e) { text = ''; }
  if (text.length > 60) { text = text.substring(0, 60); }
  return { page: page, preview: text };
}

// ── Fonts in use ──
// One pass over the document's paragraphs, grouped by font. Two deliberate
// choices:
//
//   - It never enumerates the installed font collection. Asking for
//     Font.status on that collection measured about 400 ms per font on a machine
//     with 1817 installed fonts before the probe gave up, so "scan every font" is
//     not an option. Status is asked once per font the document actually uses.
//   - It reads the fonts from paragraphs, not from the document's font list,
//     because a paragraph is where a substituted font shows up. Entries in that
//     list also carry no fontStyle member, which is how font_missing_check came
//     to throw on the only branch that could ever have reported anything.
function __fontsInUse(doc, maxParagraphs, samplesPerFinding) {
  var max = (typeof maxParagraphs === 'number' && maxParagraphs > 0) ? maxParagraphs : 50000;
  var sampleCap = (typeof samplesPerFinding === 'number' && samplesPerFinding >= 0) ? samplesPerFinding : 0;
  var byFont = {};
  var order = [];
  var paragraphs = 0;
  var truncated = false;

  for (var s = 0; s < doc.stories.length && !truncated; s++) {
    var storyParagraphs = doc.stories[s].paragraphs;
    for (var i = 0; i < storyParagraphs.length; i++) {
      if (paragraphs >= max) { truncated = true; break; }
      var para = storyParagraphs[i];
      paragraphs++;

      var key = 'unresolved|unknown';
      var family = 'unresolved';
      var style = 'unknown';
      var postscriptName = 'unresolved';
      var status = 'unknown';
      try {
        var font = para.appliedFont;
        postscriptName = String(font.postscriptName);
        family = String(font.fontFamily);
        style = String(para.fontStyle);
        key = postscriptName + '|' + style;
        status = __fontStatus(font);
      } catch (e) {}

      var record = byFont[key];
      if (!record) {
        record = {
          family: family,
          style: style,
          postscriptName: postscriptName,
          status: status,
          paragraphs: 0,
          samples: []
        };
        byFont[key] = record;
        order.push(record);
      }
      record.paragraphs++;
      if (record.status !== 'installed' && record.samples.length < sampleCap) {
        record.samples.push(__paragraphSample(para));
      }
    }
  }

  return { fonts: order, paragraphs: paragraphs, truncated: truncated };
}

function __fail(msg) { return JSON.stringify({ ok: false, error: String(msg) }); }

function __try(fn) {
  try {
    return fn();
  } catch (e) {
    return __fail(e.toString());
  }
}
`;

/**
 * Returns the helpers block. Use this instead of JSON_POLYFILL directly.
 * ScriptExecutor will inject this before every script execution.
 */
export function getExtendScriptHelpers(): string {
  return EXTENDSCRIPT_HELPERS;
}
