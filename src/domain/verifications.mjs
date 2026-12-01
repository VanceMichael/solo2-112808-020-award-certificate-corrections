// 查验回执台账（verifications）与重新确认提醒。
//
// 不变式：
// - 回执只增不删；即使后来撤回授权或勘误名称，历史回执仍原样可查。
// - 授奖撤回会停止新办的 registration/受控名册查验；公开查验仍可查，但结论是已撤回。
// - 名字勘误按用途给出需要重新确认的引用；已登记的历史回执不删除、不改写。

import { referenceStatus } from './registry.mjs';

const PURPOSES = new Set(['public_check', 'registration']);

export function projectVerifications(feeds, events = []) {
  const records = [];
  const seen = new Set();

  const absorb = (row) => {
    if (!PURPOSES.has(row.purpose)) throw new Error(`查验回执 ${row.id} 的用途未知: ${row.purpose}`);
    if (seen.has(row.id)) throw new Error(`查验回执重复登记: ${row.id}`);
    seen.add(row.id);
    records.push({
      recordId: row.id,
      reference: row.reference,
      purpose: row.purpose,
      audience: row.audience,
      occurredAt: row.occurred_at,
    });
  };
  for (const row of feeds.verifications ?? []) absorb(row);
  for (const event of events.filter((e) => e.type === 'verification_recorded')) {
    absorb({
      id: event.record_id,
      reference: event.reference,
      purpose: event.purpose,
      audience: event.audience,
      occurred_at: event.occurred_at,
    });
  }
  records.sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt));
  return records;
}

// 新办查验的闸门：撤回后合作机构不能再据此办理注册/入册。
export function canOpenVerification(view, purpose) {
  if (purpose === 'registration' && view.status === 'revoked') {
    return { allowed: false, reason: '授奖已撤回，不能作为仍有资格的依据' };
  }
  if (view.status === 'unknown') {
    return { allowed: false, reason: '查验号码无法定位' };
  }
  return { allowed: true };
}

// 合作机构历次获准查验的依据（不返回内部身份材料）。
export function partnerBasis(records, audience, registry, honors) {
  return records
    .filter((record) => record.audience === audience)
    .map((record) => {
      const status = referenceStatus(record.reference, honors, registry);
      return {
        record_id: record.recordId,
        reference: record.reference,
        purpose: record.purpose,
        occurred_at: record.occurredAt,
        basis_revision: status.entry ? status.entry.revision : null,
        current_status: status.status,
        successor_reference: status.successor ? status.successor.reference : null,
        revoked_at: status.honor?.revoked ?? null,
      };
    });
}

// 名字勘误后按用途提示哪些已登记引用需要重新确认（仅提示，不删除历史回执）。
export function reconfirmationAdvisories(records, honors, registry) {
  const advisories = [];
  for (const record of records) {
    const status = referenceStatus(record.reference, honors, registry);
    if (status.status !== 'superseded') continue;
    const honor = status.honor;
    if (record.purpose === 'registration') {
      advisories.push({
        record_id: record.recordId,
        audience: record.audience,
        reference: record.reference,
        action: 'reconfirm_registration',
        successor_reference: status.successor ? status.successor.reference : null,
        note: '授奖名称已勘误，受控名册需按当前签发重新确认',
      });
    } else {
      advisories.push({
        record_id: record.recordId,
        audience: record.audience,
        reference: record.reference,
        action: 'use_current_reference',
        successor_reference: status.successor ? status.successor.reference : null,
        note: '公开引用请改用当前查验号码，旧号码仍可查到接续出处',
      });
    }
  }
  return advisories;
}
