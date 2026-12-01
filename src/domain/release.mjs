// 公开许可（release_policies）与对外披露口径。
//
// 边界：
// - 查验者只能拿到经核定可公开的授奖信息；recipient 内部编号、代领授权、现场核验材料一律不返回。
// - limit_visibility（public_mask）一旦生效，即使旧版本公开页面曾出现姓名，也只能查效力，
//   不能借旧页面快照反推出被收回的身份，因此接续链中同样不回填姓名。
// - 撤回后号码仍可查“效力状态”，但结论是已撤回、不具资格。

import { currentVersion } from './honors.mjs';
import { lineage, referenceStatus } from './registry.mjs';

const POLICY_TYPES = new Set(['registered_name', 'preferred_name', 'validity_only']);

export function projectPolicies(feeds, events = []) {
  // 同一 (honor, audience) 以最后登记的一条为准。
  const policies = new Map();
  const absorb = (row) => {
    if (!POLICY_TYPES.has(row.type)) throw new Error(`未知的公开许可类型: ${row.type}`);
    policies.set(`${row.honor}|${row.audience}`, {
      recordId: row.id,
      honorId: row.honor,
      audience: row.audience,
      type: row.type,
      displayName: row.display_name ?? null,
    });
  };
  for (const row of feeds.release_policies ?? []) absorb(row);
  for (const event of events.filter((e) => e.type === 'policy_recorded')) {
    absorb({
      id: event.record_id,
      honor: event.honor,
      audience: event.audience,
      type: event.policy_type,
      display_name: event.display_name ?? null,
    });
  }
  return policies;
}

function policyFor(policies, honorId, audience) {
  return policies.get(`${honorId}|${audience}`) ?? null;
}

function mayShowName(honor, policy) {
  if (honor.visibilityMasked || honor.revoked) return false;
  return Boolean(policy) && policy.type !== 'validity_only';
}

// 对外查验视图：任何受众都拿不到内部身份字段。
export function disclose(reference, audience, honors, registry, policies) {
  const result = referenceStatus(reference, honors, registry);
  if (result.status === 'unknown') {
    return { reference, status: 'unknown', display: { name: null, mode: 'no_record' } };
  }
  const { honor, entry, successor, status } = result;
  const policy = policyFor(policies, honor.honorId, audience);
  const showName = mayShowName(honor, policy);
  const version = currentVersion(honor);

  let name = null;
  let mode = 'validity_only';
  if (showName) {
    if (policy.type === 'preferred_name' && policy.displayName) {
      name = policy.displayName;
    } else {
      name = version.name;
    }
    mode = policy.type === 'preferred_name' ? 'preferred_name' : 'registered_name';
  }

  // 接续链只给号码与版本，不回填历史姓名。
  const chain = lineage(reference, honors, registry).map((link) => ({
    reference: link.reference,
    revision: link.revision,
  }));

  const view = {
    reference,
    queried_revision: entry.revision,
    status,
    display: { name, mode },
    category: honor.category,
    current_revision: version.revision,
    successor_reference: successor ? successor.reference : null,
    lineage: chain,
  };
  if (honor.revoked) view.revoked_at = honor.revoked;
  return view;
}
