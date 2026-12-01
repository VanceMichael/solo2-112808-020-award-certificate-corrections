// HTTP 适配层。按角色组织端点：
// - /public   公众查验：只返回经核定可公开的授奖信息
// - /partner  合作机构：历次获准查验的依据与重新确认提醒
// - /station  现场礼宾：实体件状态、办理动作、断网补传
// - /secretariat 授奖秘书：名录版本、勘误/撤回、授权、补发闸门
//
// 内部 recipient 编号、代领授权明细与现场身份核对材料不会从 /public、/partner 返回。

import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

import { AppStore, loadFeeds } from '../store/store.mjs';
import { JsonlJournal } from '../store/journal.mjs';

export async function createApp({ sourceDir, journalPath }) {
  const feeds = await loadFeeds(sourceDir);
  const journal = journalPath ? new JsonlJournal(journalPath) : null;
  const store = journal ? await AppStore.create(feeds, journal) : new AppStore(feeds, makeMemoryJournal());

  const server = createServer((request, response) => handle(request, response, store));
  return { server, store };
}

// 测试用：无持久化的内存日志。
function makeMemoryJournal() {
  const events = [];
  return {
    append: (event) => events.push(event),
    readAll: async () => events,
  };
}

async function readJson(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw Object.assign(new Error('请求体不是合法 JSON'), { status: 400 });
  }
}

function send(response, status, payload) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(payload));
}

async function handle(request, response, store) {
  const url = new URL(request.url, 'http://localhost');
  const parts = url.pathname.split('/').filter(Boolean);
  try {
    if (request.method === 'GET' && parts[0] === 'health') {
      return send(response, 200, { ok: true });
    }

    // ---- 公众 ----
    if (parts[0] === 'public') {
      if (request.method === 'GET' && parts[1] === 'verify') {
        const reference = url.searchParams.get('reference');
        if (!reference) throw Object.assign(new Error('缺少 reference'), { status: 400 });
        return send(response, 200, store.publicView(reference, 'public'));
      }
      if (request.method === 'POST' && parts[1] === 'verify') {
        const body = await readJson(request);
        const view = store.publicView(body.reference, 'public');
        const result = await store.recordVerification({
          record_id: body.record_id,
          reference: body.reference,
          purpose: 'public_check',
          audience: 'public',
          occurred_at: body.occurred_at,
        });
        return send(response, 201, { receipt: result.event.record_id, view });
      }
    }

    // ---- 合作机构 ----
    if (parts[0] === 'partner') {
      const audience = parts[1];
      if (!audience) throw Object.assign(new Error('缺少合作机构标识'), { status: 400 });
      if (request.method === 'GET' && parts[2] === 'verifications') {
        return send(response, 200, { audience, basis: store.partnerAudit(audience) });
      }
      if (request.method === 'GET' && parts[2] === 'verify') {
        const reference = url.searchParams.get('reference');
        if (!reference) throw Object.assign(new Error('缺少 reference'), { status: 400 });
        // 合作机构视图受各自 release_policies 约束（可能仅查效力）。
        return send(response, 200, store.publicView(reference, audience));
      }
      if (request.method === 'POST' && parts[2] === 'verify') {
        const body = await readJson(request);
        const result = await store.recordVerification({
          record_id: body.record_id,
          reference: body.reference,
          purpose: body.purpose ?? 'registration',
          audience,
          occurred_at: body.occurred_at,
        });
        return send(response, 201, { receipt: result.event.record_id, view: result.view });
      }
      if (request.method === 'GET' && parts[2] === 'advisories') {
        return send(response, 200, {
          audience,
          advisories: store.advisories().filter((item) => item.audience === audience),
        });
      }
    }

    // ---- 现场礼宾 ----
    if (parts[0] === 'station') {
      if (request.method === 'GET' && parts[1] === 'physical') {
        const ref = parts[2];
        if (!ref) throw Object.assign(new Error('缺少实体编码'), { status: 400 });
        return send(response, 200, {
          state: store.physicalState(ref),
          instruction: store.stationInstructionFor(ref),
        });
      }
      if (request.method === 'POST' && parts[1] === 'identity-checks') {
        const body = await readJson(request);
        const result = await store.reportIdentityCheck(body);
        return send(response, 201, { recorded: result.event?.record_id ?? body.record_id, idempotent: result.idempotent });
      }
      if (request.method === 'POST' && parts[1] === 'handoffs') {
        const body = await readJson(request);
        const result = await store.reportStationFact(body);
        return send(response, 201, {
          recorded: result.event?.record_id ?? body.record_id,
          idempotent: result.idempotent,
          assessment: result.assessment,
        });
      }
      if (request.method === 'POST' && parts[1] === 'printer-states') {
        const body = await readJson(request);
        const result = await store.confirmPrinterState(body);
        return send(response, 201, { recorded: result.event?.record_id ?? body.record_id, idempotent: result.idempotent });
      }
      if (request.method === 'POST' && parts[1] === 'dispositions') {
        const body = await readJson(request);
        const result = await store.markPhysicalDisposition(body);
        return send(response, 201, { recorded: result.event?.record_id ?? body.record_id, idempotent: result.idempotent });
      }
    }

    // ---- 授奖秘书 ----
    if (parts[0] === 'secretariat') {
      if (request.method === 'GET' && parts[1] === 'honors') {
        if (parts[2]) return send(response, 200, store.honorSummary(parts[2]));
        return send(response, 200, { honors: [...store.honors.keys()].map((id) => store.honorSummary(id)) });
      }
      if (request.method === 'POST' && parts[1] === 'honors') {
        const body = await readJson(request);
        const result = await store.addHonor(body);
        return send(response, 201, { recorded: result.event?.record_id ?? body.record_id, idempotent: result.idempotent });
      }
      if (request.method === 'POST' && parts[1] === 'changes') {
        const body = await readJson(request);
        const result = await store.recordChange(body);
        return send(response, 201, { recorded: result.event?.record_id ?? body.record_id, idempotent: result.idempotent });
      }
      if (request.method === 'POST' && parts[1] === 'references') {
        const body = await readJson(request);
        const result = await store.registerReference(body);
        return send(response, 201, { recorded: result.event?.record_id ?? body.record_id, idempotent: result.idempotent });
      }
      if (request.method === 'POST' && parts[1] === 'policies') {
        const body = await readJson(request);
        const result = await store.recordPolicy(body);
        return send(response, 201, { recorded: result.event?.record_id ?? body.record_id, idempotent: result.idempotent });
      }
      if (request.method === 'POST' && parts[1] === 'authorities') {
        const body = await readJson(request);
        const result = await store.grantAuthority(body);
        return send(response, 201, { recorded: result.event?.record_id ?? body.record_id, idempotent: result.idempotent });
      }
      if (request.method === 'POST' && parts[1] === 'prints') {
        const body = await readJson(request);
        const result = await store.registerPrint(body);
        return send(response, 201, { recorded: result.event?.record_id ?? body.record_id, idempotent: result.idempotent });
      }
      if (request.method === 'POST' && parts[1] === 'reissues') {
        const body = await readJson(request);
        const result = await store.reissueCertificate(body);
        return send(response, 201, { recorded: result.event?.record_id ?? body.record_id, idempotent: result.idempotent, new_revision: result.event?.new_revision });
      }
      if (request.method === 'GET' && parts[1] === 'advisories') {
        return send(response, 200, { advisories: store.advisories() });
      }
    }

    send(response, 404, { error: '未登记的端点' });
  } catch (error) {
    send(response, error.status ?? 500, { error: error.message });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 8050);
  const sourceDir = process.env.SAMPLES_DIR ?? new URL('../../samples/', import.meta.url).pathname;
  const journalPath = process.env.JOURNAL_PATH ?? new URL('../../data/events.jsonl', import.meta.url).pathname;
  const { server } = await createApp({ sourceDir, journalPath });
  server.listen(port, '127.0.0.1', () => {
    console.log(`发证查验服务已启动 http://127.0.0.1:${server.address().port}/health`);
  });
}
