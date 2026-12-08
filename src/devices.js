'use strict';

/**
 * Deterministic constraint filter. Search rank is never proof of a match.
 * Unknown data is kept separate from known mismatches and never auto-selected.
 */
function selectDevice(candidates, requirements) {
  if (!Array.isArray(candidates)) throw new TypeError('candidates must be an array');
  if (!requirements || typeof requirements !== 'object') {
    throw new TypeError('requirements must be an object');
  }

  const evaluated = candidates.map((candidate, index) => {
    const hardReasons = [];
    const unknowns = [];
    if (!candidate || typeof candidate !== 'object') {
      hardReasons.push('候选数据无效');
      return { index, candidate, hardReasons, unknowns };
    }
    if (requirements.pinCount !== undefined) {
      if (!Number.isInteger(candidate.pinCount)) unknowns.push('针数数据未知');
      else if (candidate.pinCount !== requirements.pinCount) {
        hardReasons.push(`针数不匹配：需要 ${requirements.pinCount}，候选为 ${candidate.pinCount}`);
      }
    }
    if (requirements.footprints?.length) {
      if (typeof candidate.footprint !== 'string' || !candidate.footprint) unknowns.push('封装数据未知');
      else if (!requirements.footprints.includes(candidate.footprint)) {
        hardReasons.push(`封装不匹配：候选为 ${candidate.footprint}`);
      }
    }
    if (requirements.minVoltageV !== undefined) {
      if (!Number.isFinite(candidate.maxVoltageV)) unknowns.push(`缺少耐压数据（需要至少 ${requirements.minVoltageV}V）`);
      else if (candidate.maxVoltageV < requirements.minVoltageV) {
        hardReasons.push(`耐压不足：需要至少 ${requirements.minVoltageV}V`);
      }
    }
    if (candidate.inStock === false) hardReasons.push('库存已确认无货');
    else if (candidate.inStock !== true) unknowns.push('库存未确认有货');
    if (typeof candidate.partNumber !== 'string' || candidate.partNumber.trim() === '') {
      hardReasons.push('缺少可追溯料号');
    }
    return { index, candidate, hardReasons, unknowns };
  });

  const eligible = evaluated.filter(item => item.hardReasons.length === 0 && item.unknowns.length === 0);
  const pending = evaluated.filter(item => item.hardReasons.length === 0 && item.unknowns.length > 0);
  const rejected = evaluated.filter(item => item.hardReasons.length > 0);
  if (eligible.length === 0) {
    return {
      status: pending.length ? 'needs_verification' : 'no_match',
      selected: null,
      pending: pending.map(({ index, candidate, unknowns }) => ({
        index,
        partNumber: candidate?.partNumber ?? null,
        unknowns,
      })),
      rejected: rejected.map(({ index, candidate, hardReasons }) => ({
        index,
        partNumber: candidate?.partNumber ?? null,
        reasons: hardReasons,
      })),
      alternatives: evaluated.map(({ candidate, hardReasons, unknowns }) => ({
        partNumber: candidate?.partNumber ?? null,
        description: candidate?.description ?? null,
        differences: [...hardReasons, ...unknowns],
      })),
    };
  }

  // Keep source order only among candidates that passed every required check.
  const winner = eligible[0];
  return {
    status: 'selected',
    selected: winner.candidate,
    pending: pending.map(({ index, candidate, unknowns }) => ({ index, partNumber: candidate?.partNumber ?? null, unknowns })),
    rejected: rejected.map(({ index, candidate, hardReasons }) => ({ index, partNumber: candidate?.partNumber ?? null, reasons: hardReasons })),
  };
}

module.exports = { selectDevice };
