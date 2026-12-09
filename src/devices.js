'use strict';

/** Deterministic device filter. Search rank is never evidence; unknown fields fail closed. */
function selectDevice(candidates, requirements) {
  if (!Array.isArray(candidates)) throw new TypeError('candidates must be an array');
  if (!requirements || typeof requirements !== 'object') throw new TypeError('requirements must be an object');
  const evaluated = candidates.map((candidate, index) => {
    const hardReasons = []; const unknowns = [];
    if (!candidate || typeof candidate !== 'object') return { index, candidate, hardReasons: ['候选数据无效'], unknowns };
    if (requirements.pinCount !== undefined) {
      if (!Number.isInteger(candidate.pinCount)) unknowns.push('针数数据未知');
      else if (candidate.pinCount !== requirements.pinCount) hardReasons.push(`针数不匹配：需要 ${requirements.pinCount}，候选为 ${candidate.pinCount}`);
    }
    if (requirements.footprints?.length) {
      if (typeof candidate.footprint !== 'string' || !candidate.footprint) unknowns.push('封装数据未知');
      else if (!requirements.footprints.includes(candidate.footprint)) hardReasons.push(`封装不匹配：候选为 ${candidate.footprint}`);
    }
    if (requirements.minVoltageV !== undefined) {
      if (!Number.isFinite(candidate.maxVoltageV)) unknowns.push(`缺少耐压数据（需要至少 ${requirements.minVoltageV}V）`);
      else if (candidate.maxVoltageV < requirements.minVoltageV) hardReasons.push(`耐压不足：需要至少 ${requirements.minVoltageV}V`);
    }
    if (requirements.interfaces?.length) {
      if (!Array.isArray(candidate.interfaces) || candidate.interfaces.length === 0) unknowns.push('接口类型未知');
      else {
        const normalized = candidate.interfaces.map(value => value.toLowerCase());
        const missing = requirements.interfaces.filter(value => !normalized.some(item => item.includes(value.toLowerCase())));
        if (missing.length) hardReasons.push(`缺少所需接口：${missing.join(', ')}`);
      }
    }
    if (requirements.supplyVoltageV !== undefined) {
      const range = candidate.supplyVoltageV;
      if (!range || !Number.isFinite(range.min) || !Number.isFinite(range.max)) unknowns.push('供电电压范围未知');
      else if (requirements.supplyVoltageV < range.min || requirements.supplyVoltageV > range.max) hardReasons.push(`供电范围不覆盖 ${requirements.supplyVoltageV}V`);
    }
    if (requirements.operatingTemperatureC) {
      const required = requirements.operatingTemperatureC; const range = candidate.operatingTemperatureC;
      if (!range || !Number.isFinite(range.min) || !Number.isFinite(range.max)) unknowns.push('工作温度范围未知');
      else if (range.min > required.min || range.max < required.max) hardReasons.push('工作温度范围未覆盖要求');
    }
    if (requirements.maxTemperatureAccuracyC !== undefined) {
      if (!Number.isFinite(candidate.temperatureAccuracyC)) unknowns.push('温度精度未知');
      else {
        if (candidate.temperatureAccuracyC > requirements.maxTemperatureAccuracyC) hardReasons.push(`温度精度不满足：误差 ${candidate.temperatureAccuracyC}°C`);
        if (!requirements.temperatureAccuracyRangeC) unknowns.push('温度精度要求未指定适用温区');
        if (requirements.temperatureAccuracyRangeC) {
          const required = requirements.temperatureAccuracyRangeC; const validRange = candidate.temperatureAccuracyRangeC;
          if (!validRange || !Number.isFinite(validRange.min) || !Number.isFinite(validRange.max)) unknowns.push('温度精度适用范围未知');
          else if (validRange.min > required.min || validRange.max < required.max) hardReasons.push('温度精度适用范围未覆盖要求');
        }
      }
    }
    if (requirements.manufacturer) {
      if (!candidate.manufacturer) unknowns.push('制造商未知');
      else if (candidate.manufacturer.toLowerCase() !== requirements.manufacturer.toLowerCase()) hardReasons.push('制造商不匹配');
    }
    if (requirements.descriptionIncludes) {
      if (typeof candidate.description !== 'string') unknowns.push('器件名称/型号未知');
      else if (!candidate.description.toLowerCase().includes(requirements.descriptionIncludes.toLowerCase())) hardReasons.push('器件型号不匹配');
    }
    if (requirements.datasheetRequired && !candidate.datasheet) unknowns.push('数据手册链接未知');
    if (candidate.inStock === false) hardReasons.push('库存已确认无货');
    else if (candidate.inStock !== true) unknowns.push('库存未确认有货');
    if (typeof candidate.partNumber !== 'string' || !candidate.partNumber.trim()) hardReasons.push('缺少可追溯料号');
    return { index, candidate, hardReasons, unknowns };
  });
  const eligible = evaluated.filter(item => !item.hardReasons.length && !item.unknowns.length);
  const pending = evaluated.filter(item => !item.hardReasons.length && item.unknowns.length);
  const rejected = evaluated.filter(item => item.hardReasons.length);
  if (!eligible.length) return {
    status: pending.length ? 'needs_verification' : 'no_match', selected: null,
    pending: pending.map(({ index, candidate, unknowns }) => ({ index, partNumber: candidate?.partNumber ?? null, unknowns })),
    rejected: rejected.map(({ index, candidate, hardReasons }) => ({ index, partNumber: candidate?.partNumber ?? null, reasons: hardReasons })),
    alternatives: evaluated.map(({ candidate, hardReasons, unknowns }) => ({ partNumber: candidate?.partNumber ?? null, description: candidate?.description ?? null, differences: [...hardReasons, ...unknowns] })),
  };
  const winner = eligible[0];
  return { status: 'selected', selected: winner.candidate,
    pending: pending.map(({ index, candidate, unknowns }) => ({ index, partNumber: candidate?.partNumber ?? null, unknowns })),
    rejected: rejected.map(({ index, candidate, hardReasons }) => ({ index, partNumber: candidate?.partNumber ?? null, reasons: hardReasons })) };
}
module.exports = { selectDevice };
