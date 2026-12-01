// 应用服务：装载来源资料、追加事件、重建各投影，并提供写入命令。
// 所有写操作先在当前投影上校验，再以事件形式追加；重复 record_id 幂等。

import { readdir, readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

import { projectAuthority, assessHandover } from '../domain/authority.mjs';
import { projectHonors } from '../domain/honors.mjs';
import { projectPhysical, physicalStatus, reissueGuard, stationInstruction } from '../domain/physical.mjs';
import { disclose, projectPolicies } from '../domain/release.mjs';
import { projectRegistry, referenceStatus } from '../domain/registry.mjs';
import {
  canOpenVerification,
  partnerBasis,
  projectVerifications,
  reconfirmationAdvisories,
} from '../domain/verifications.mjs';

const FEED_NAMES = [
  'honors',
  'changes',
  'authority',
  'prints',
  'station_facts',
  'cert_registry',
  'release_policies',
  'verifications',
  'station_checks',
];

export async function loadFeeds(sourceDir) {
  const feeds = {};
  const files = await readdir(sourceDir);
  const available = new Set(files);
  for (const name of FEED_NAMES) {
    if (!available.has(`${name}.json`)) {
      feeds[name] = [];
      continue;
    }
    feeds[name] = JSON.parse(await readFile(new URL(`${name}.json`, pathToFileURL(`${sourceDir.replace(/\/?$/, '/')}`))));
  }
  return feeds;
}

export class AppStore {
  constructor(feeds, journal) {
    this.feeds = feeds;
    this.journal = journal;
    this.events = [];
    this.knownRecordIds = new Set();
    this.rebuild();
  }

  static async create(feeds, journal) {
    const store = new AppStore(feeds, journal);
    store.events = await journal.readAll();
    // 日志里的事件在重建时再次校验，重复主键直接拒绝。
    store.collectRecordIds(store.events);
    store.rebuild();
    return store;
  }

  collectRecordIds(events) {
    for (const event of events) {
      if (event.record_id && this.knownRecordIds.has(event.record_id)) {
        throw new Error(`事件记录编号冲突: ${event.record_id}`);
      }
      if (event.record_id) this.knownRecordIds.add(event.record_id);
    }
  }

  rebuild() {
    this.honors = projectHonors(this.feeds, this.events);
    this.registry = projectRegistry(this.feeds, this.events);
    this.policies = projectPolicies(this.feeds, this.events);
    this.authority = projectAuthority(this.feeds, this.events);
    this.physical = projectPhysical(this.feeds, this.events);
    this.verifications = projectVerifications(this.feeds, this.events);
  }

  async record(event) {
    if (event.record_id) {
      if (this.knownRecordIds.has(event.record_id)) {
        return { idempotent: true, event: null };
      }
      this.knownRecordIds.add(event.record_id);
    }
    event = { ...event, logged_at: new Date().toISOString() };
    await this.journal.append(event);
    this.events.push(event);
    this.rebuild();
    return { idempotent: false, event };
  }

  requireHonor(honorId) {
    const honor = this.honors.get(honorId);
    if (!honor) throw Object.assign(new Error(`授奖不存在: ${honorId}`), { status: 404 });
    return honor;
  }

  // ---- 授奖与名录（秘书处） ----

  async addHonor(command) {
    if (this.honors.has(command.honor_id)) {
      throw Object.assign(new Error(`授奖编号已存在: ${command.honor_id}`), { status: 409 });
    }
    return this.record({
      type: 'honor_added',
      record_id: command.record_id,
      honor: command.honor_id,
      recipient: command.recipient,
      public_name: command.public_name,
      category: command.category,
      release_version: 1,
      decided_at: command.decided_at,
    });
  }

  async recordChange(command) {
    this.requireHonor(command.honor_id);
    return this.record({
      type: 'change_recorded',
      record_id: command.record_id,
      honor: command.honor_id,
      kind: command.kind,
      new_name: command.new_name ?? null,
      public_mask: command.public_mask ?? false,
      decided_at: command.decided_at,
    });
  }

  async registerReference(command) {
    this.requireHonor(command.honor_id);
    if (this.registry.byReference.has(command.reference)) {
      throw Object.assign(new Error(`查验号码已登记: ${command.reference}`), { status: 409 });
    }
    return this.record({
      type: 'reference_registered',
      record_id: command.record_id,
      honor: command.honor_id,
      reference: command.reference,
      revision: command.revision,
    });
  }

  async recordPolicy(command) {
    this.requireHonor(command.honor_id);
    return this.record({
      type: 'policy_recorded',
      record_id: command.record_id,
      honor: command.honor_id,
      audience: command.audience,
      policy_type: command.policy_type,
      display_name: command.display_name ?? null,
    });
  }

  async grantAuthority(command) {
    this.requireHonor(command.honor_id);
    return this.record({
      type: 'authority_granted',
      record_id: command.record_id,
      honor: command.honor_id,
      delegate: command.delegate,
      scope: command.scope,
      valid_from: command.valid_from,
      valid_to: command.valid_to,
    });
  }

  // ---- 印刷与实体件（礼宾/印厂） ----

  async registerPrint(command) {
    this.requireHonor(command.honor_id);
    if (this.physical.prints.has(command.physical_ref)) {
      throw Object.assign(new Error(`实体编码已登记: ${command.physical_ref}`), { status: 409 });
    }
    return this.record({
      type: 'print_registered',
      record_id: command.record_id,
      honor: command.honor_id,
      physical_ref: command.physical_ref,
      release_revision: command.release_revision,
      printer_state: command.printer_state,
    });
  }

  async confirmPrinterState(command) {
    if (!this.physical.prints.has(command.physical_ref)) {
      throw Object.assign(new Error(`实体件不存在: ${command.physical_ref}`), { status: 404 });
    }
    return this.record({
      type: 'printer_state_confirmed',
      record_id: command.record_id,
      physical_ref: command.physical_ref,
      printer_state: command.printer_state,
      confirmed_at: command.confirmed_at,
    });
  }

  async markPhysicalDisposition(command) {
    if (!this.physical.prints.has(command.physical_ref)) {
      throw Object.assign(new Error(`实体件不存在: ${command.physical_ref}`), { status: 404 });
    }
    return this.record({
      type: 'physical_disposition',
      record_id: command.record_id,
      physical_ref: command.physical_ref,
      disposition: command.disposition,
      decided_at: command.decided_at,
      note: command.note ?? null,
    });
  }

  async reissueCertificate(command) {
    const honor = this.requireHonor(command.honor_id);
    const newRevision = honor.versions[honor.versions.length - 1].revision + 1;
    const guard = reissueGuard(this.physical, command.honor_id, newRevision);
    if (!guard.allowed) throw Object.assign(new Error(guard.reason), { status: 409, details: guard });
    return this.record({
      type: 'certificate_reissued',
      record_id: command.record_id,
      honor: command.honor_id,
      new_physical_ref: command.new_physical_ref,
      new_revision: newRevision,
      old_refs: guard.outstanding,
      decided_at: command.decided_at,
    });
  }

  // ---- 现场（礼宾） ----

  async reportIdentityCheck(command) {
    this.requireHonor(command.honor_id);
    return this.record({
      type: 'identity_checked',
      check_id: command.record_id,
      record_id: command.record_id,
      honor: command.honor_id,
      delegate: command.delegate,
      identity_match: command.identity_match,
      checked_at: command.checked_at,
    });
  }

  // 现场交付：按 handed_at 当时能核实的身份范围给动作；补传保留原始时点。
  async reportStationFact(command) {
    this.requireHonor(command.honor_id);
    if (
      command.item_kind === 'certificate' &&
      !this.physical.prints.has(command.physical_ref)
    ) {
      throw Object.assign(
        new Error(`证书实体号无法在印刷批次中定位: ${command.physical_ref}`),
        { status: 422 }
      );
    }
    if (
      command.item_kind === 'certificate' &&
      this.physical.prints.get(command.physical_ref).honorId !== command.honor_id
    ) {
      throw Object.assign(
        new Error(`实体件 ${command.physical_ref} 不属于授奖 ${command.honor_id}`),
        { status: 422 }
      );
    }
    const assessment = assessHandover(
      {
        honorId: command.honor_id,
        delegate: command.delegate,
        itemKind: command.item_kind,
        handedAt: command.handed_at,
        witnessRef: command.witness_ref,
      },
      this.authority
    );
    const event = await this.record({
      type: 'station_fact_reported',
      record_id: command.record_id,
      honor: command.honor_id,
      physical_ref: command.physical_ref,
      delegate: command.delegate,
      witness_ref: command.witness_ref,
      handed_at: command.handed_at,
      reported_at: command.reported_at,
      item_kind: command.item_kind,
      assessment,
    });
    return { ...event, assessment };
  }

  // ---- 查验 ----

  async recordVerification(command) {
    const view = this.publicView(command.reference, command.audience);
    const gate = canOpenVerification(view, command.purpose);
    if (!gate.allowed) throw Object.assign(new Error(gate.reason), { status: 409 });
    const event = await this.record({
      type: 'verification_recorded',
      record_id: command.record_id,
      reference: command.reference,
      purpose: command.purpose,
      audience: command.audience,
      occurred_at: command.occurred_at,
    });
    return { ...event, view };
  }

  // ---- 读取模型 ----

  publicView(reference, audience = 'public') {
    return disclose(reference, audience, this.honors, this.registry, this.policies);
  }

  referenceState(reference) {
    return referenceStatus(reference, this.honors, this.registry);
  }

  physicalState(physicalRef) {
    return physicalStatus(this.physical, physicalRef);
  }

  stationInstructionFor(physicalRef) {
    return stationInstruction(this.physical, this.honors, physicalRef);
  }

  partnerAudit(audience) {
    return partnerBasis(this.verifications, audience, this.registry, this.honors);
  }

  advisories() {
    return reconfirmationAdvisories(this.verifications, this.honors, this.registry);
  }

  honorSummary(honorId) {
    const honor = this.requireHonor(honorId);
    const refs = this.registry.byHonor.get(honorId) ?? [];
    return {
      honor_id: honorId,
      recipient_internal: honor.recipient,
      category: honor.category,
      current_revision: honor.versions[honor.versions.length - 1].revision,
      visibility_masked: honor.visibilityMasked,
      revoked_at: honor.revoked,
      versions: honor.versions,
      references: refs.map((entry) => ({ reference: entry.reference, revision: entry.revision })),
    };
  }
}
