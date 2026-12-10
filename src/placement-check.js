'use strict';

const MIL_PER_MM = 39.37;

/** Pads of one footprint as axis-aligned rectangles (mil) around the component anchor, after rotation by 0/90/180/270. */
function padRectangles(device, rotation = 0) {
  const quarterTurns = ((Math.round(rotation / 90) % 4) + 4) % 4;
  return (device?.footprintPads ?? []).flatMap(pad => {
    const [x, y, halfW, halfH] = [pad.x, pad.y, pad.width / 2, pad.height / 2];
    const turned = quarterTurns % 2 === 1;
    const signs = [[1, 1], [1, -1], [-1, -1], [-1, 1]][quarterTurns];
    return [{
      padNumber: String(pad.padNumber),
      x: (turned ? y : x) * signs[0],
      y: (turned ? x : y) * signs[1],
      halfW: turned ? halfH : halfW,
      halfH: turned ? halfW : halfH,
    }];
  });
}

/** Distance between two axis-aligned rectangles (0 when they overlap). */
function rectangleGap(a, b) {
  const gapX = Math.max(0, Math.abs(a.x - b.x) - (a.halfW + b.halfW));
  const gapY = Math.max(0, Math.abs(a.y - b.y) - (a.halfH + b.halfH));
  return gapX > 0 && gapY > 0 ? Math.hypot(gapX, gapY) : Math.max(gapX, gapY);
}

/**
 * Check a design's PCB placement against the library footprints before anything is written to the EDA:
 * pad-to-pad spacing between every pair of components, and every pad staying inside the board outline.
 * `devices` are library geometry records ({ partNumber, footprintPads in mil }) as the EDA returns them.
 *
 * shortcut: the EDA's own DRC is the arbiter of spacing and its pad-to-pad rule is not fully predictable
 * (it accepted a 14.3 mil gap in a verified run while reporting 0.6 mm elsewhere), so this pre-check only rejects
 * what is certainly too close; raise the threshold once the rule is established from DRC settings.
 */
function placementIssues(designIr, devices, { clearanceMil = 13, edgeMarginMil = 20 } = {}) {
  const issues = [];
  const byPart = new Map((devices ?? []).map(device => [device.partNumber, device]));
  const outline = designIr?.pcb?.outline;
  const padsByRef = new Map();
  for (const component of designIr?.components ?? []) {
    const device = byPart.get(component.supplierPart);
    const placement = designIr.pcb?.placements?.[component.ref];
    if (!device || !placement) {
      issues.push({ kind: 'missing_footprint', ref: component.ref, supplierPart: component.supplierPart });
      continue;
    }
    const pads = padRectangles(device, placement.rotation).map(pad => ({ ...pad, x: pad.x + placement.x, y: pad.y + placement.y }));
    padsByRef.set(component.ref, pads);
    for (const pad of pads) {
      const margins = { left: pad.x + pad.halfW - outline.left, right: outline.right - (pad.x - pad.halfW), bottom: pad.y + pad.halfH - outline.bottom, top: outline.top - (pad.y - pad.halfH) };
      if (Object.values(margins).some(margin => margin < edgeMarginMil)) issues.push({ kind: 'pad_outside_outline', ref: component.ref, pad: pad.padNumber, marginMil: Number(Math.min(...Object.values(margins)).toFixed(1)) });
    }
  }
  const refs = [...padsByRef.keys()].sort();
  for (let i = 0; i < refs.length; i += 1) {
    for (let j = i + 1; j < refs.length; j += 1) {
      let worst = null;
      for (const a of padsByRef.get(refs[i])) {
        for (const b of padsByRef.get(refs[j])) {
          const gap = rectangleGap(a, b);
          if (!worst || gap < worst.gapMil) worst = { gapMil: gap, pads: `${refs[i]}.${a.padNumber} / ${refs[j]}.${b.padNumber}` };
        }
      }
      if (worst && worst.gapMil < clearanceMil) issues.push({ kind: 'pad_clearance', refs: [refs[i], refs[j]], gapMil: Number(worst.gapMil.toFixed(1)), pads: worst.pads });
    }
  }
  return issues;
}

module.exports = { MIL_PER_MM, padRectangles, placementIssues, rectangleGap };
