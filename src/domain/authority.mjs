// 代领授权（authority）与现场身份核对（station_checks）的投影。
//
// 关键区分：
// - scope 可能是 certificate、medal 或 both；领过纪念物不能推定证书也已交。
// - identity_match 只说明眼前人员身份已确认，不代表其有权代收该物品。
// - 授权窗口按实际办理时点（handed_at）判断，valid_to 不含终止时刻；
//   授权事后变更或印厂补传，不能用迟到信息改变当时结论。

import { withinWindow } from './time.mjs';

const SCOPES = new Set(['certificate', 'medal', 'both']);

export function projectAuthority(feeds, events = []) {
  const grants = [];
  const checks = new Map();

  const absorbGrant = (row) => {
    if (!SCOPES.has(row.scope)) throw new Error(`授权 ${row.id} 的 scope 未知: ${row.scope}`);
    grants.push({
      recordId: row.id,
      honorId: row.honor,
      delegate: row.delegate,
      scope: row.scope,
      validFrom: row.valid_from,
      validTo: row.valid_to,
    });
  };
  for (const row of feeds.authority ?? []) absorbGrant(row);
  for (const event of events.filter((e) => e.type === 'authority_granted')) {
    absorbGrant({
      id: event.record_id,
      honor: event.honor,
      delegate: event.delegate,
      scope: event.scope,
      valid_from: event.valid_from,
      valid_to: event.valid_to,
    });
  }

  const absorbCheck = (row) => {
    checks.set(row.id, {
      checkId: row.id,
      honorId: row.honor,
      delegate: row.delegate,
      identityMatch: Boolean(row.identity_match),
      checkedAt: row.checked_at,
    });
  };
  for (const row of feeds.station_checks ?? []) absorbCheck(row);
  for (const event of events.filter((e) => e.type === 'identity_checked')) {
    absorbCheck({
      id: event.check_id,
      honor: event.honor,
      delegate: event.delegate,
      identity_match: event.identity_match,
      checked_at: event.checked_at,
    });
  }

  return { grants, checks };
}

function scopeCovers(scope, itemKind) {
  if (scope === 'both') return true;
  return scope === itemKind;
}

// 找出某代领人在 at 时点对某授奖、某物品的有效授权。
export function effectiveGrant(grants, { honorId, delegate, itemKind, at }) {
  return grants.find(
    (grant) =>
      grant.honorId === honorId &&
      grant.delegate === delegate &&
      scopeCovers(grant.scope, itemKind) &&
      withinWindow(at, grant.validFrom, grant.validTo)
  );
}

// 现场办理一笔交付时实际能核实到的身份与授权范围。
export function assessHandover({ honorId, delegate, itemKind, handedAt, witnessRef }, authority) {
  const check = witnessRef ? authority.checks.get(witnessRef) ?? null : null;
  const identityConfirmed = Boolean(check && check.identityMatch && check.delegate === delegate);
  const grant = effectiveGrant(authority.grants, { honorId, delegate, itemKind, at: handedAt });

  let decision;
  if (identityConfirmed && grant) {
    decision = 'deliver';
  } else if (identityConfirmed && !grant) {
    // 身份已验明但没有该物品的代收授权：保留已发生的交付，转后台处置，
    // 不出第二张可当场交付的证。
    decision = 'retain_back_office';
  } else {
    decision = 'block';
  }

  return {
    decision,
    identity_confirmed: identityConfirmed,
    authority_scope: grant ? grant.scope : null,
    grant_record: grant ? grant.recordId : null,
    witness_check: check ? check.checkId : null,
    reason:
      decision === 'deliver'
        ? '身份与授权范围均满足'
        : decision === 'retain_back_office'
          ? '身份已确认但缺少该物品的代领授权，保留交付并通知后台'
          : '身份无法确认或缺少有效核对材料，暂缓交付',
  };
}
