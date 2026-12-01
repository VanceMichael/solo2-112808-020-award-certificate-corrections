import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MemoryJournal } from '../src/store/journal.mjs';
import { AppStore, loadFeeds } from '../src/store/store.mjs';

const samplesDir = new URL('../samples/', import.meta.url).pathname;

async function makeStore() {
  const feeds = await loadFeeds(samplesDir);
  return new AppStore(feeds, new MemoryJournal());
}

test('同名授奖按内部编号隔离，H1 勘名不波及 H2', async () => {
  const store = await makeStore();
  const h1 = store.honorSummary('H1');
  const h2 = store.honorSummary('H2');

  // H1 经历 V1 改名许晨、V2 收回公开姓名许可；H2 仍是许辰。
  assert.equal(h1.current_revision, 2);
  assert.equal(h1.versions.at(-1).name, '许晨');
  assert.equal(h1.visibility_masked, true);
  assert.equal(h2.current_revision, 1);
  assert.equal(h2.versions.at(-1).name, '许辰');
  assert.equal(h2.visibility_masked, false);
  // 内部编号不同，公开名相同是允许的。
  assert.notEqual(h1.recipient_internal, h2.recipient_internal);
});

test('旧查验号码可查效力并标明接续号码', async () => {
  const store = await makeStore();
  const oldView = store.publicView('K-3310', 'public');
  assert.equal(oldView.status, 'superseded');
  assert.equal(oldView.successor_reference, 'K-7951');
  assert.equal(oldView.current_revision, 2);
  // 接续链保留出处，逐版本可追溯。
  assert.deepEqual(
    oldView.lineage.map((link) => link.reference),
    ['K-3310', 'K-7951']
  );

  const currentView = store.publicView('K-7951', 'public');
  assert.equal(currentView.status, 'current');
  assert.equal(currentView.successor_reference, null);
});

test('收回公开姓名许可后，旧号码与当前号码都只查效力、不返回姓名', async () => {
  const store = await makeStore();
  for (const reference of ['K-3310', 'K-7951']) {
    const view = store.publicView(reference, 'public');
    assert.equal(view.display.mode, 'validity_only');
    assert.equal(view.display.name, null);
  }
  // H2 仍允许公开姓名。
  const h2View = store.publicView('K-3311', 'public');
  assert.equal(h2View.display.mode, 'registered_name');
  assert.equal(h2View.display.name, '许辰');
});

test('公众与合作机构视图都不泄露内部身份与代领材料', async () => {
  const store = await makeStore();
  const view = store.publicView('K-3310', 'public');
  const serialized = JSON.stringify(view);
  for (const secret of ['P81', 'Rel4', 'Rel5', 'W17', 'witness', 'delegate', 'valid_from']) {
    assert.ok(!serialized.includes(secret), `公开视图泄露了内部字段: ${secret}`);
  }
});

test('常用名授权的合作机构看到常用名而非本名', async () => {
  const store = await makeStore();
  await store.recordPolicy({
    record_id: 'KP1',
    honor_id: 'H2',
    audience: 'SocietyC',
    policy_type: 'preferred_name',
    display_name: '阿辰',
  });
  const view = store.publicView('K-3311', 'SocietyC');
  assert.equal(view.display.mode, 'preferred_name');
  assert.equal(view.display.name, '阿辰');
  // 公众仍看核定本名。
  assert.equal(store.publicView('K-3311', 'public').display.name, '许辰');
});

test('撤回授奖后号码仍可查效力，但结论为已撤回且阻断新办注册', async () => {
  const store = await makeStore();
  await store.recordChange({
    record_id: 'V9',
    honor_id: 'H2',
    kind: 'revoke',
    decided_at: '2026-12-05T09:00:00+08:00',
  });
  const view = store.publicView('K-3311', 'public');
  assert.equal(view.status, 'revoked');
  assert.equal(view.display.name, null);
  assert.equal(view.revoked_at, '2026-12-05T09:00:00+08:00');

  await assert.rejects(
    () =>
      store.recordVerification({
        record_id: 'W9',
        reference: 'K-3311',
        purpose: 'registration',
        audience: 'SocietyB',
        occurred_at: '2026-12-05T10:00:00+08:00',
      }),
    /撤回/
  );
  // 公开查验仍然可查（只是结论为已撤回），并登记回执。
  const publicCheck = await store.recordVerification({
    record_id: 'W10',
    reference: 'K-3311',
    purpose: 'public_check',
    audience: 'public',
    occurred_at: '2026-12-05T10:05:00+08:00',
  });
  assert.equal(publicCheck.view.status, 'revoked');
});

test('授权按 scope 与实际交付时点判断，纪念物授权不能推定证书授权', async () => {
  const store = await makeStore();
  // E1：Rel4 证书授权窗口内（08:00–10:30），09:55 交付证书。
  const e1 = await store.reportStationFact({
    record_id: 'E1',
    honor_id: 'H1',
    physical_ref: 'T48-006',
    delegate: 'Rel4',
    witness_ref: 'W17',
    handed_at: '2026-12-04T09:55:00+08:00',
    reported_at: '2026-12-04T10:45:00+08:00',
    item_kind: 'certificate',
  });
  assert.equal(e1.assessment.decision, 'deliver');

  // E2：Rel5 纪念物授权，交纪念物合法。
  const e2 = await store.reportStationFact({
    record_id: 'E2',
    honor_id: 'H1',
    physical_ref: 'MED-006',
    delegate: 'Rel5',
    witness_ref: 'W18',
    handed_at: '2026-12-04T11:15:00+08:00',
    reported_at: '2026-12-04T11:30:00+08:00',
    item_kind: 'medal',
  });
  assert.equal(e2.assessment.decision, 'deliver');

  // E3：Rel5 身份匹配但无证书授权 → 保留交付转后台，不能出第二张证。
  const e3 = await store.reportStationFact({
    record_id: 'E3',
    honor_id: 'H1',
    physical_ref: 'T51-023',
    delegate: 'Rel5',
    witness_ref: 'W19',
    handed_at: '2026-12-04T11:18:00+08:00',
    reported_at: '2026-12-04T11:31:00+08:00',
    item_kind: 'certificate',
  });
  assert.equal(e3.assessment.decision, 'retain_back_office');
  assert.equal(e3.assessment.authority_scope, null);
});

test('valid_to 不含终止时刻，边界时刻授权已失效', async () => {
  const store = await makeStore();
  const assessment = await store.reportStationFact({
    record_id: 'E4',
    honor_id: 'H1',
    physical_ref: 'MED-007',
    delegate: 'Rel5',
    witness_ref: 'W18',
    handed_at: '2026-12-04T13:45:00+08:00', // 恰为 valid_to
    reported_at: '2026-12-04T14:00:00+08:00',
    item_kind: 'medal',
  });
  assert.equal(assessment.assessment.decision, 'retain_back_office');
});

test('已签领的旧版证书不能按未交付处理，补发须先回收或失效旧件', async () => {
  const store = await makeStore();
  await store.reportStationFact({
    record_id: 'E1',
    honor_id: 'H1',
    physical_ref: 'T48-006',
    delegate: 'Rel4',
    witness_ref: 'W17',
    handed_at: '2026-12-04T09:55:00+08:00',
    reported_at: '2026-12-04T10:45:00+08:00',
    item_kind: 'certificate',
  });
  const instruction = store.stationInstructionFor('T48-006');
  assert.equal(instruction.instruction, 'already_handed_over');
  assert.equal(instruction.stale, true);

  // 旧件未处置前，补发被拦截。
  await assert.rejects(
    () =>
      store.reissueCertificate({
        record_id: 'R1',
        honor_id: 'H1',
        new_physical_ref: 'T60-001',
        decided_at: '2026-12-05T09:00:00+08:00',
      }),
    /两份现行/
  );

  // 所有已交付旧件回收/失效后才放行补发，版本递增。
  await store.markPhysicalDisposition({
    record_id: 'D10',
    physical_ref: 'T48-006',
    disposition: 'recovered',
    decided_at: '2026-12-05T09:10:00+08:00',
    note: '旧证已收回',
  });
  // E3 是身份已验明但无授权的保留交付，同样要失效，不能留下第二张可验现行证。
  await store.markPhysicalDisposition({
    record_id: 'D11',
    physical_ref: 'T51-023',
    disposition: 'invalidated',
    decided_at: '2026-12-05T09:12:00+08:00',
    note: '越权交付件作废',
  });
  const reissue = await store.reissueCertificate({
    record_id: 'R1',
    honor_id: 'H1',
    new_physical_ref: 'T60-001',
    decided_at: '2026-12-05T09:20:00+08:00',
  });
  assert.equal(reissue.event.new_revision, 3);
  const reissued = store.physicalState('T60-001');
  assert.equal(reissued.kind, 'certificate');
  assert.equal(reissued.print.release_revision, 3);
  assert.equal(reissued.handed_over, false);
});

test('未签领旧版可拦截或暂扣，报废件不得交付', async () => {
  const store = await makeStore();
  // T51-023 是版本2，H1 当前版本2，本身不旧；改成更旧场景：新增可拦截件
  await store.registerPrint({
    record_id: 'P10',
    honor_id: 'H2',
    physical_ref: 'T48-099',
    release_revision: 1,
    printer_state: 'interceptable',
  });
  // 先把 H2 勘名升到版本2，使 T48-099 成为旧版。
  await store.recordChange({
    record_id: 'V20',
    honor_id: 'H2',
    kind: 'amend_name',
    new_name: '许晨光',
    decided_at: '2026-12-06T09:00:00+08:00',
  });
  const intercept = store.stationInstructionFor('T48-099');
  assert.equal(intercept.instruction, 'intercept');

  await store.confirmPrinterState({
    record_id: 'PS10',
    physical_ref: 'T48-099',
    printer_state: 'scrapped',
    confirmed_at: '2026-12-06T10:00:00+08:00',
  });
  assert.equal(store.stationInstructionFor('T48-099').instruction, 'scrapped');
});

test('查验回执只增不删，勘误后按用途给出重新确认提醒', async () => {
  const store = await makeStore();
  const before = store.verifications.length;
  // 样本中 W1、W3 都引用了被接续的 K-3310。
  const advisories = store.advisories();
  const refs = advisories.map((item) => item.record_id).sort();
  assert.ok(refs.includes('W1'));
  assert.ok(refs.includes('W3'));
  const registration = advisories.find((item) => item.record_id === 'W1');
  assert.equal(registration.action, 'reconfirm_registration');
  const publicCheck = advisories.find((item) => item.record_id === 'W3');
  assert.equal(publicCheck.action, 'use_current_reference');

  // 历史回执仍在，且数量不因为勘误而减少。
  assert.equal(store.verifications.length, before);
  assert.ok(store.verifications.some((record) => record.recordId === 'W1'));
});

test('合作机构能确认历次获准查验的依据', async () => {
  const store = await makeStore();
  const basis = store.partnerAudit('SocietyB');
  assert.equal(basis.length, 1);
  assert.equal(basis[0].record_id, 'W1');
  assert.equal(basis[0].current_status, 'superseded');
  assert.equal(basis[0].successor_reference, 'K-7951');
  // 依据视图不含内部身份。
  assert.ok(!JSON.stringify(basis).includes('P81'));
});

test('证书实体号必须能在印刷批次定位，纪念物独立编号不受此限', async () => {
  const store = await makeStore();
  await assert.rejects(
    () =>
      store.reportStationFact({
        record_id: 'E60',
        honor_id: 'H1',
        physical_ref: 'GHOST-1',
        delegate: 'Rel4',
        witness_ref: 'W17',
        handed_at: '2026-12-04T09:50:00+08:00',
        reported_at: '2026-12-04T10:00:00+08:00',
        item_kind: 'certificate',
      }),
    /印刷批次/
  );
  // 纪念物实体号独立编制，无需存在于 prints。
  const medal = await store.reportStationFact({
    record_id: 'E61',
    honor_id: 'H1',
    physical_ref: 'MED-999',
    delegate: 'Rel5',
    witness_ref: 'W18',
    handed_at: '2026-12-04T11:20:00+08:00',
    reported_at: '2026-12-04T11:40:00+08:00',
    item_kind: 'medal',
  });
  assert.equal(medal.assessment.decision, 'deliver');
  assert.equal(store.physicalState('MED-999').kind, 'medal');
});

test('断网恢复后补传保留原始 handed_at，重复记录幂等', async () => {
  const store = await makeStore();
  const payload = {
    record_id: 'E40',
    honor_id: 'H2',
    physical_ref: 'T48-007',
    delegate: 'Rel4',
    witness_ref: 'W17',
    handed_at: '2026-12-04T09:30:00+08:00',
    reported_at: '2026-12-04T15:00:00+08:00', // 入网时间明显晚于实际交付
    item_kind: 'certificate',
  };
  const first = await store.reportStationFact(payload);
  assert.equal(first.idempotent, false);
  const stored = store.physical.facts.find((fact) => fact.recordId === 'E40');
  assert.equal(stored.handedAt, payload.handed_at);
  assert.equal(stored.reportedAt, payload.reported_at);

  const second = await store.reportStationFact({ ...payload });
  assert.equal(second.idempotent, true);
  assert.equal(store.physical.facts.filter((fact) => fact.recordId === 'E40').length, 1);
});
