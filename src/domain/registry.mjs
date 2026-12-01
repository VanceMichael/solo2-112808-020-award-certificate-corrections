// 对外查验号码（cert_registry）的投影与接续链。
// 旧号码在公示后可能已被引用，因此任何号码都保留出处，并标明被哪一份有效签发接续。

import { currentVersion } from './honors.mjs';

export function projectRegistry(feeds, events = []) {
  const byReference = new Map();
  const byHonor = new Map();

  const absorb = (row) => {
    const entry = {
      recordId: row.id,
      honorId: row.honor,
      reference: row.reference,
      revision: row.revision,
    };
    if (byReference.has(entry.reference)) {
      throw new Error(`查验号码重复登记: ${entry.reference}`);
    }
    byReference.set(entry.reference, entry);
    if (!byHonor.has(entry.honorId)) byHonor.set(entry.honorId, []);
    byHonor.get(entry.honorId).push(entry);
  };

  for (const row of feeds.cert_registry ?? []) absorb(row);
  for (const event of events.filter((e) => e.type === 'reference_registered')) {
    absorb({ id: event.record_id, honor: event.honor, reference: event.reference, revision: event.revision });
  }
  for (const list of byHonor.values()) list.sort((a, b) => a.revision - b.revision);
  return { byReference, byHonor };
}

// 号码对应授奖当前的状态。撤回优先于勘误判断。
export function referenceStatus(reference, honors, registry) {
  const entry = registry.byReference.get(reference);
  if (!entry) return { status: 'unknown', entry: null, honor: null };
  const honor = honors.get(entry.honorId);
  if (!honor) return { status: 'unknown', entry, honor: null };
  const current = currentVersion(honor);
  if (honor.revoked) {
    return { status: 'revoked', entry, honor, successor: null };
  }
  if (entry.revision === current.revision) {
    return { status: 'current', entry, honor, successor: null };
  }
  if (entry.revision < current.revision) {
    const successor = (registry.byHonor.get(entry.honorId) ?? []).find(
      (candidate) => candidate.revision === current.revision
    ) ?? null;
    return { status: 'superseded', entry, honor, successor };
  }
  return { status: 'unmatched', entry, honor, successor: null };
}

// 完整接续链：从该号码的版本一直到当前有效版本，每跳都给出号码。
export function lineage(reference, honors, registry) {
  const first = registry.byReference.get(reference);
  if (!first) return [];
  const chain = [];
  for (const entry of (registry.byHonor.get(first.honorId) ?? [])) {
    if (entry.revision >= first.revision) {
      const version = honors.get(first.honorId)?.versions.find((v) => v.revision === entry.revision);
      chain.push({
        reference: entry.reference,
        revision: entry.revision,
        name: version ? version.name : null,
      });
    }
  }
  return chain;
}
