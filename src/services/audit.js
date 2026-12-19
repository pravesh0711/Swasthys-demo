const { computeAuditEntryHash, randomId } = require('../crypto');

async function appendAuditLog(store, { actorId, actorRole, action, patientId = null, targetId = null, metadata = {} }) {
  const timestamp = new Date().toISOString();
  return store.runTransaction(async (tx) => {
    const head = (await tx.get('meta', 'audit_head')) || { id: 'audit_head', seq: 0, lastHash: 'GENESIS' };
    const seq = head.seq + 1;
    const prevHash = head.lastHash || 'GENESIS';
    const id = `aud_${String(seq).padStart(8, '0')}_${randomId()}`;
    const core = {
      id,
      seq,
      prevHash,
      actorId,
      actorRole,
      action,
      patientId,
      targetId,
      metadata,
      timestamp,
    };
    const entryHash = computeAuditEntryHash(core);
    const fullEntry = { ...core, entryHash };
    await tx.set('audit_logs', id, fullEntry);
    await tx.set('meta', 'audit_head', { id: 'audit_head', seq, lastHash: entryHash, updatedAt: timestamp });
    return fullEntry;
  });
}

async function verifyAuditChain(store) {
  const logs = await store.list('audit_logs');
  logs.sort((a, b) => a.seq - b.seq);
  let expectedPrev = 'GENESIS';
  for (const entry of logs) {
    if (entry.prevHash !== expectedPrev) {
      return { valid: false, brokenAtSeq: entry.seq, total: logs.length };
    }
    const { entryHash, ...core } = entry;
    if (computeAuditEntryHash(core) !== entryHash) {
      return { valid: false, brokenAtSeq: entry.seq, total: logs.length };
    }
    expectedPrev = entryHash;
  }
  return { valid: true, brokenAtSeq: null, total: logs.length, headHash: expectedPrev };
}

module.exports = { appendAuditLog, verifyAuditChain };
