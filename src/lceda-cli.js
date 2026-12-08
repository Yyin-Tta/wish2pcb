'use strict';

/** Decode the CLI's console output (UTF-8 when piped by Node, otherwise Windows GBK). */
function decodeCliOutput(stdout) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(stdout);
  } catch {
    return new TextDecoder('gbk').decode(stdout);
  }
}

/** Parse and validate lceda-pro's JSON response envelope. */
function parseCliEnvelope(stdout) {
  const text = decodeCliOutput(stdout);
  const firstBrace = text.indexOf('{');
  if (firstBrace < 0) throw new Error(`lceda-pro returned no JSON envelope: ${text.trim()}`);
  let envelope;
  try {
    envelope = JSON.parse(text.slice(firstBrace));
  } catch (error) {
    throw new Error(`Could not parse lceda-pro JSON response: ${error.message}`);
  }
  if (envelope.ok !== true) {
    const detail = envelope.error?.message ?? JSON.stringify(envelope.error ?? envelope);
    throw new Error(`lceda-pro invoke failed: ${detail}`);
  }
  return envelope.value;
}

module.exports = { decodeCliOutput, parseCliEnvelope };
