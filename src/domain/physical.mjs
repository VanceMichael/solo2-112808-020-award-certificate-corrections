// 实体件（印刷证书 prints、纪念物）与现场交付（station_facts）的投影和处置规则。
//
// 关注点：
// - 发去印刷的旧版本与新版本可能并存；印厂按单确认 interceptor 可拦截、delivered 已送达、
//   scrapped 已报废、unknown 状态未知。
// - 旧版已到领取点但未签领时可暂扣待更正证；已被验明身份/授权领走后，勘误不能当作从未交付。
// - 补发前必须确认旧件已回收或失效，避免两份现行实体证同时可验。

const PRINTER_STATES = new Set(['interceptable', 'delivered', 'scrapped', 'unknown']);

export function projectPhysical(feeds, events = []) {
  const prints = new Map(); // physical_ref -> print
  const facts = [];
  const dispositions = new Map(); // physical_ref -> 处置记录

  const absorbPrint = (row) => {
    if (!PRINTER_STATES.has(row.printer_state)) {
      throw new Error(`实体件 ${row.physical_ref} 的印厂状态未知: ${row.printer_state}`);
    }
    prints.set(row.physical_ref, {
      recordId: row.id,
      honorId: row.honor,
      physicalRef: row.physical_ref,
      releaseRevision: row.release_version,
      printerState: row.printer_state,
    });
  };
  for (const row of feeds.prints ?? []) absorbPrint(row);

  const absorbFact = (row) => {
    facts.push({
      recordId: row.id,
      honorId: row.honor,
      physicalRef: row.physical_ref,
      delegate: row.delegate,
      witnessRef: row.witness_ref,
      handedAt: row.handed_at,
      reportedAt: row.reported_at,
      itemKind: row.item_kind,
    });
  };
  for (const row of feeds.station_facts ?? []) absorbFact(row);
  for (const row of (feeds.physical_dispositions ?? [])) {
    dispositions.set(row.physical_ref, {
      physicalRef: row.physical_ref,
      disposition: row.disposition,
      decidedAt: row.decided_at,
      note: row.note ?? null,
    });
  }

  for (const event of events) {
    if (event.type === 'print_registered') {
      absorbPrint({
        id: event.record_id,
        honor: event.honor,
        physical_ref: event.physical_ref,
        release_version: event.release_revision,
        printer_state: event.printer_state,
      });
    } else if (event.type === 'printer_state_confirmed') {
      const print = prints.get(event.physical_ref);
      if (!print) throw new Error(`印厂状态更新引用了不存在的实体件: ${event.physical_ref}`);
      if (!PRINTER_STATES.has(event.printer_state)) {
        throw new Error(`实体件 ${event.physical_ref} 的印厂状态未知: ${event.printer_state}`);
      }
      print.printerState = event.printer_state;
    } else if (event.type === 'station_fact_reported') {
      absorbFact({
        id: event.record_id,
        honor: event.honor,
        physical_ref: event.physical_ref,
        delegate: event.delegate,
        witness_ref: event.witness_ref,
        handed_at: event.handed_at,
        reported_at: event.reported_at,
        item_kind: event.item_kind,
      });
    } else if (event.type === 'physical_disposition') {
      dispositions.set(event.physical_ref, {
        physicalRef: event.physical_ref,
        disposition: event.disposition,
        decidedAt: event.decided_at,
        note: event.note ?? null,
      });
    } else if (event.type === 'certificate_reissued') {
      // 补发即登记一张新版本实体件，初始处于印厂可拦截状态，尚未到领取点。
      if (!prints.has(event.new_physical_ref)) {
        prints.set(event.new_physical_ref, {
          recordId: event.record_id,
          honorId: event.honor,
          physicalRef: event.new_physical_ref,
          releaseRevision: event.new_revision,
          printerState: 'interceptable',
        });
      }
    }
  }

  facts.sort((a, b) => Date.parse(a.handedAt) - Date.parse(b.handedAt));
  return { prints, facts, dispositions };
}

export function factsFor(physical, physicalRef) {
  return physical.facts.filter((fact) => fact.physicalRef === physicalRef);
}

// 实体件当前状态：交付事实优先，其次印厂/处置状态。
export function physicalStatus(physical, physicalRef) {
  const print = physical.prints.get(physicalRef);
  const facts = factsFor(physical, physicalRef);
  const disposition = physical.dispositions.get(physicalRef) ?? null;
  const signed = facts.length > 0;
  return {
    physical_ref: physicalRef,
    kind: print ? 'certificate' : 'medal',
    print: print
      ? {
          release_revision: print.releaseRevision,
          printer_state: print.printerState,
        }
      : null,
      disposition,
      handover_count: facts.length,
      handed_over: signed,
  };
}

// 领取点视角：这件证书现在该怎么处理。
export function stationInstruction(physical, honors, physicalRef) {
  const print = physical.prints.get(physicalRef);
  if (!print) {
    return { physical_ref: physicalRef, instruction: 'not_a_certificate', note: '纪念物独立编号，不走印厂版本核对' };
  }
  const honor = honors.get(print.honorId);
  const facts = factsFor(physical, physicalRef);
  const disposition = physical.dispositions.get(physicalRef);
  const currentRevision = honor.versions[honor.versions.length - 1].revision;
  const stale = print.releaseRevision < currentRevision;

  if (facts.length > 0) {
    return {
      physical_ref: physicalRef,
      instruction: 'already_handed_over',
      stale,
      note: stale
        ? '旧版已签领，勘误不能视为未交付；走换证/补发并先回收或失效旧件'
        : '已签领，无需重复动作',
    };
  }
  if (disposition?.disposition === 'held') {
    return { physical_ref: physicalRef, instruction: 'held', stale, note: disposition.note ?? '暂扣待更正证' };
  }
  if (print.printerState === 'scrapped') {
    return { physical_ref: physicalRef, instruction: 'scrapped', stale, note: '已报废，不得交付' };
  }
  if (stale) {
    if (print.printerState === 'interceptable') {
      return { physical_ref: physicalRef, instruction: 'intercept', stale: true, note: '旧版可拦截，转暂扣待更正证' };
    }
    return {
      physical_ref: physicalRef,
      instruction: stale ? 'hold_pending_correction' : 'ready',
      stale,
      note: stale ? '旧版已送达且未签领，暂扣待更正证' : '可按当前版本交付',
    };
  }
  if (print.printerState === 'unknown') {
    return { physical_ref: physicalRef, instruction: 'locate_first', stale: false, note: '印厂状态未知，先定位再决定' };
  }
  return { physical_ref: physicalRef, instruction: 'ready', stale: false, note: '可按当前版本交付' };
}

// 补发闸门：同一授奖若仍有可验的现行实体证书，拒绝再开一张。
export function reissueGuard(physical, honorId, newRevision) {
  const outstanding = [];
  for (const print of physical.prints.values()) {
    if (print.honorId !== honorId) continue;
    const facts = factsFor(physical, print.physicalRef);
    const disposition = physical.dispositions.get(print.physicalRef);
    const neutralized =
      print.printerState === 'scrapped' ||
      disposition?.disposition === 'recovered' ||
      disposition?.disposition === 'invalidated';
    if (facts.length > 0 && !neutralized) {
      if (!outstanding.includes(print.physicalRef)) outstanding.push(print.physicalRef);
    }
  }
  if (outstanding.length > 0) {
    return {
      allowed: false,
      reason: '存在已交付且未回收/失效的实体证书，补发会造成两份现行证同时可验',
      outstanding,
    };
  }
  return { allowed: true, new_revision: newRevision };
}
