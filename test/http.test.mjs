import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { createApp } from '../src/http/server.mjs';

const samplesDir = new URL('../samples/', import.meta.url).pathname;

async function startApp(journalPath = null) {
  const app = await createApp({ sourceDir: samplesDir, journalPath });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const stop = async () => {
    app.server.close();
    app.server.closeAllConnections();
    await once(app.server, 'close');
  };
  return { base, stop, store: app.store };
}

async function post(base, path, body) {
  const response = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

test('公众查验返回接续与效力，但不返回内部身份字段', async () => {
  const { base, stop } = await startApp();
  try {
    const response = await fetch(`${base}/public/verify?reference=K-3310`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.status, 'superseded');
    assert.equal(body.successor_reference, 'K-7951');
    assert.equal(body.display.name, null);
    assert.equal(body.display.mode, 'validity_only');
    for (const secret of ['P81', 'Rel4', 'W17', 'delegate', 'witness']) {
      assert.ok(!JSON.stringify(body).includes(secret));
    }
  } finally {
    await stop();
  }
});

test('未知号码返回 unknown 而非 500', async () => {
  const { base, stop } = await startApp();
  try {
    const response = await fetch(`${base}/public/verify?reference=NOPE`);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).status, 'unknown');
  } finally {
    await stop();
  }
});

test('公众查验登记回执；撤回后合作机构新办注册被 409 拦截', async () => {
  const { base, stop } = await startApp();
  try {
    const receipt = await post(base, '/public/verify', {
      record_id: 'WP1',
      reference: 'K-3311',
      occurred_at: '2026-12-04T12:00:00+08:00',
    });
    assert.equal(receipt.status, 201);

    await post(base, '/secretariat/changes', {
      record_id: 'V9',
      honor_id: 'H2',
      kind: 'revoke',
      decided_at: '2026-12-05T09:00:00+08:00',
    });
    const blocked = await post(base, '/partner/SocietyB/verify', {
      record_id: 'WP2',
      reference: 'K-3311',
      purpose: 'registration',
      occurred_at: '2026-12-05T10:00:00+08:00',
    });
    assert.equal(blocked.status, 409);
    assert.match(blocked.body.error, /撤回/);
  } finally {
    await stop();
  }
});

test('合作机构查看历次查验依据与重新确认提醒', async () => {
  const { base, stop } = await startApp();
  try {
    const audit = await fetch(`${base}/partner/SocietyB/verifications`).then((r) => r.json());
    assert.equal(audit.basis.length, 1);
    assert.equal(audit.basis[0].record_id, 'W1');
    assert.equal(audit.basis[0].successor_reference, 'K-7951');

    const advisories = await fetch(`${base}/partner/SocietyB/advisories`).then((r) => r.json());
    assert.ok(advisories.advisories.some((item) => item.record_id === 'W1'));
  } finally {
    await stop();
  }
});

test('现场交付按身份与授权范围给动作，越权交付保留转后台', async () => {
  const { base, stop } = await startApp();
  try {
    const ok = await post(base, '/station/handoffs', {
      record_id: 'E1',
      honor_id: 'H1',
      physical_ref: 'T48-006',
      delegate: 'Rel4',
      witness_ref: 'W17',
      handed_at: '2026-12-04T09:55:00+08:00',
      reported_at: '2026-12-04T10:45:00+08:00',
      item_kind: 'certificate',
    });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.assessment.decision, 'deliver');

    const overreach = await post(base, '/station/handoffs', {
      record_id: 'E3',
      honor_id: 'H1',
      physical_ref: 'T51-023',
      delegate: 'Rel5',
      witness_ref: 'W19',
      handed_at: '2026-12-04T11:18:00+08:00',
      reported_at: '2026-12-04T11:31:00+08:00',
      item_kind: 'certificate',
    });
    assert.equal(overreach.body.assessment.decision, 'retain_back_office');

    const physical = await fetch(`${base}/station/physical/T51-023`).then((r) => r.json());
    assert.equal(physical.state.handed_over, true);
    assert.equal(physical.instruction.instruction, 'already_handed_over');
  } finally {
    await stop();
  }
});

test('同一笔交付重复补传幂等，不产生第二条事实', async () => {
  const { base, stop, store } = await startApp();
  try {
    const payload = {
      record_id: 'E40',
      honor_id: 'H2',
      physical_ref: 'T48-007',
      delegate: 'Rel4',
      witness_ref: 'W17',
      handed_at: '2026-12-04T09:40:00+08:00',
      reported_at: '2026-12-04T15:00:00+08:00',
      item_kind: 'certificate',
    };
    const first = await post(base, '/station/handoffs', payload);
    const second = await post(base, '/station/handoffs', payload);
    assert.equal(first.body.idempotent, false);
    assert.equal(second.body.idempotent, true);
    assert.equal(store.physical.facts.filter((fact) => fact.recordId === 'E40').length, 1);
  } finally {
    await stop();
  }
});

test('秘书处增补授奖与版本，公开端立刻可查', async () => {
  const { base, stop } = await startApp();
  try {
    const created = await post(base, '/secretariat/honors', {
      record_id: 'H9',
      honor_id: 'H9',
      recipient: 'P90',
      public_name: '林一',
      category: 'Service',
      decided_at: '2026-12-07T09:00:00+08:00',
    });
    assert.equal(created.status, 201);
    await post(base, '/secretariat/references', {
      record_id: 'D9',
      honor_id: 'H9',
      reference: 'K-9001',
      revision: 1,
    });
    await post(base, '/secretariat/policies', {
      record_id: 'K9',
      honor_id: 'H9',
      audience: 'public',
      policy_type: 'registered_name',
    });
    const view = await fetch(`${base}/public/verify?reference=K-9001`).then((r) => r.json());
    assert.equal(view.status, 'current');
    assert.equal(view.display.name, '林一');
    assert.ok(!JSON.stringify(view).includes('P90'));
  } finally {
    await stop();
  }
});

test('事件日志持久化：重启后状态原样恢复，历史回执仍在', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'award-journal-'));
  const journalPath = join(dir, 'events.jsonl');
  try {
    const first = await startApp(journalPath);
    await post(first.base, '/secretariat/changes', {
      record_id: 'V30',
      honor_id: 'H2',
      kind: 'amend_name',
      new_name: '许晨光',
      decided_at: '2026-12-08T09:00:00+08:00',
    });
    await post(first.base, '/station/handoffs', {
      record_id: 'E50',
      honor_id: 'H2',
      physical_ref: 'T48-007',
      delegate: 'Rel4',
      witness_ref: 'W17',
      handed_at: '2026-12-04T09:45:00+08:00',
      reported_at: '2026-12-08T10:00:00+08:00',
      item_kind: 'certificate',
    });
    await first.stop();

    const lines = (await readFile(journalPath, 'utf8')).trim().split('\n');
    assert.equal(lines.length, 2);

    const second = await startApp(journalPath);
    try {
      assert.equal(second.store.honorSummary('H2').versions.at(-1).name, '许晨光');
      assert.ok(second.store.physical.facts.some((fact) => fact.recordId === 'E50'));
      // 重启后再补同一笔仍然幂等。
      const again = await post(second.base, '/station/handoffs', {
        record_id: 'E50',
        honor_id: 'H2',
        physical_ref: 'T48-007',
        delegate: 'Rel4',
        witness_ref: 'W17',
        handed_at: '2026-12-04T09:45:00+08:00',
        reported_at: '2026-12-08T10:00:00+08:00',
        item_kind: 'certificate',
      });
      assert.equal(again.body.idempotent, true);
    } finally {
      await second.stop();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
