// 授奖版本、勘误与撤回的投影。
//
// 不变式：
// - recipient 是机构内部唯一编号；公开名允许重复，针对某一授奖的变更不得改动同名的另一授奖。
// - 授奖撤回（revoke）与仅勘误名称（amend_name）后果不同：撤回后不能作为仍有资格的依据；
//   勘名会生成接续版本，旧查验号码必须能查到被哪一份有效签发接续。
// - limit_visibility 只收窄公开许可（仅查效力），不产生新版本、不改授奖效力。

import { instant } from './time.mjs';

const CHANGE_KIND = new Set(['amend_name', 'limit_visibility', 'revoke']);

// 把来源 honors/changes 与日志中的变更事件合并为每个授奖的版本时间线。
export function projectHonors(feeds, events = []) {
  const honors = new Map();
  for (const row of feeds.honors ?? []) {
    honors.set(row.id, {
      honorId: row.id,
      recipient: row.recipient,
      category: row.category,
      originalName: row.public_name,
      versions: [
        {
          revision: row.release_version,
          name: row.public_name,
          effectiveFrom: null,
          supersededAt: null,
          reason: 'initial',
        },
      ],
      currentRevision: row.release_version,
      visibilityMasked: false,
      revoked: null, // 撤回决定时间
    });
  }

  for (const event of events.filter((e) => e.type === 'honor_added')) {
    if (honors.has(event.honor)) {
      throw new Error(`授奖编号冲突: ${event.honor}`);
    }
    honors.set(event.honor, {
      honorId: event.honor,
      recipient: event.recipient,
      category: event.category,
      originalName: event.public_name,
      versions: [
        {
          revision: event.release_version ?? 1,
          name: event.public_name,
          effectiveFrom: event.decided_at ?? null,
          supersededAt: null,
          reason: 'initial',
        },
      ],
      currentRevision: event.release_version ?? 1,
      visibilityMasked: false,
      revoked: null,
    });
  }

  const changes = [
    ...(feeds.changes ?? []).map((row) => ({
      id: row.id,
      honor: row.honor,
      kind: row.kind,
      newName: row.new_name,
      publicMask: row.public_mask,
      decidedAt: row.decided_at,
    })),
    ...events
      .filter((event) => event.type === 'change_recorded')
      .map((event) => ({
        id: event.record_id,
        honor: event.honor,
        kind: event.kind,
        newName: event.new_name,
        publicMask: event.public_mask,
        decidedAt: event.decided_at,
      })),
  ].sort((a, b) => instant(a.decidedAt) - instant(b.decidedAt));

  for (const change of changes) {
    const honor = honors.get(change.honor);
    if (!honor) throw new Error(`变更 ${change.id} 引用了不存在的授奖 ${change.honor}`);
    if (!CHANGE_KIND.has(change.kind)) {
      throw new Error(`变更 ${change.id} 的类型未知: ${change.kind}`);
    }
    if (change.kind === 'amend_name') {
      if (typeof change.newName !== 'string' || change.newName.length === 0) {
        throw new Error(`勘名变更 ${change.id} 缺少新名称`);
      }
      const previous = honor.versions[honor.versions.length - 1];
      previous.supersededAt = change.decidedAt;
      honor.currentRevision += 1;
      honor.versions.push({
        revision: honor.currentRevision,
        name: change.newName,
        effectiveFrom: change.decidedAt,
        supersededAt: null,
        reason: 'amend_name',
        changeId: change.id,
      });
    } else if (change.kind === 'limit_visibility') {
      honor.visibilityMasked = Boolean(change.publicMask);
    } else if (change.kind === 'revoke') {
      honor.revoked = change.decidedAt;
    }
  }

  return honors;
}

export function currentVersion(honor) {
  return honor.versions[honor.versions.length - 1];
}

// 在某个时点生效的授奖版本（用于按历史时点核对，而非用当前状态倒推）。
export function versionAt(honor, at) {
  const t = instant(at);
  let picked = honor.versions[0];
  for (const version of honor.versions) {
    if (version.effectiveFrom === null || instant(version.effectiveFrom) <= t) {
      picked = version;
    }
  }
  return picked;
}

// 同一时点两个同名授奖必须按内部编号区分，改名只影响指定授奖。
export function findSameName(honors, name) {
  return [...honors.values()].filter(
    (honor) => currentVersion(honor).name === name || honor.originalName === name
  );
}
