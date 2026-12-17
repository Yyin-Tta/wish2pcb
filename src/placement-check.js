'use strict';

const MIL_PER_MM = 39.37;
const SIDE = { left: '左', right: '右', bottom: '下', top: '上' };

/** Said the same way before the EDA and after its DRC. */
const outsideOutline = (issue, edgeMarginMil = 20) => `${issue.ref} 的焊盘 ${issue.pad} 离板框${SIDE[issue.side] ?? ''}边只有 ${issue.marginMil} mil，至少需要 ${edgeMarginMil} mil（负数表示伸出了板框）：请把它往板内挪，或加大板框。`;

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
 * shortcut: the EDA's own DRC is the arbiter of spacing. Its default rule reported a clearance of 0.59843 on
 * 2026-12-10, which is 6 mil in the units the DRC reports, so this 13 mil pre-check only rejects what is
 * certainly too close; raise the threshold once more DRC settings have been read from real boards.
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
      // From the pad's near edge on each side. Measured to its far edge until 2026-12-17, which let a connector set
      // right on the edge through: the EDA's DRC then refused the routed board for copper on the board outline.
      const margins = { left: pad.x - pad.halfW - outline.left, right: outline.right - (pad.x + pad.halfW), bottom: pad.y - pad.halfH - outline.bottom, top: outline.top - (pad.y + pad.halfH) };
      const side = Object.keys(margins).reduce((nearest, name) => (margins[name] < margins[nearest] ? name : nearest), 'left');
      if (margins[side] < edgeMarginMil) issues.push({ kind: 'pad_outside_outline', ref: component.ref, pad: pad.padNumber, side, marginMil: Number(margins[side].toFixed(1)) });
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

module.exports = { MIL_PER_MM, padRectangles, placementIssues, rectangleGap, outsideOutline };
