# 表彰证书的更正、代领与对外查验

## 本地资料服务

资料使用模拟编号、组织和时点，供合作方在本机联调。它们记录各方分别报告的事实。准备 Node.js 22.23.4 与 npm 后，可直接运行：

```sh
npm ci --offline
npm test
npm run sources
```

默认在本机 8040 端口读取演练资料，环境变量 `PORT` 可更改监听端口。
`GET /feeds` 返回资料名称清单，`GET /feeds/资料名` 返回对应原始记录的 JSON 数组。所有资料也可直接从 `samples` 读取。
测试检查资料与读取接口、来源记录之间的关联和原始记录内容。

## 资料约定

honors 的 recipient 为机构内部唯一编号，public_name 允许多个 recipient 重名，release_version 由秘书处编号。changes 的 public_mask 表示授权收窄为仅查效力。authority 的 scope 可能为 certificate、medal 或 both，valid_to 不包含终止时刻。prints 的 physical_ref 为厂批次下实体编码。station_facts 的 handed_at 为实际交付，reported_at 为入网时间，witness_ref 关联现场的身份核对。verifications 的 purpose 区分公开查询和合作机构办理证明，reference 为对外查验号码，cert_registry.revision 给出号码对应授奖版本。release_policies 的 audience 指可以查受控回执的组织，type 为可用名字或仅查效力。
原始资料的空值以 JSON null 表示，编号按各表的来源解释。除另有说明外，带时区的时间戳按实际时点比较。

- `honors` 包含 `id`、`recipient`、`public_name`、`category`、`release_version`。
- `changes` 包含 `id`、`honor`、`kind`、`new_name`、`public_mask`、`decided_at`。
- `authority` 包含 `id`、`honor`、`delegate`、`scope`、`valid_from`、`valid_to`。
- `prints` 包含 `id`、`honor`、`physical_ref`、`release_version`、`printer_state`。
- `station_facts` 包含 `id`、`honor`、`physical_ref`、`delegate`、`witness_ref`、`handed_at`、`reported_at`、`item_kind`。
- `cert_registry` 包含 `id`、`honor`、`reference`、`revision`。
- `release_policies` 包含 `id`、`honor`、`audience`、`type`。
- `verifications` 包含 `id`、`reference`、`purpose`、`audience`、`occurred_at`。

`station_checks` witness_ref 在站点签收记录使用，对应当班核验人看到的原始核对材料。identity_match 只代表眼前人员身份已确认，不能说明其有权代收某物。

station_facts 的 item_kind 说明所记载的物品。证书实体号在 prints 查，纪念物实体号独立编制。
- `station_checks` 包含 `id`、`honor`、`delegate`、`identity_match`、`checked_at`。

## 发证、领证与公众查验服务

`samples` 是各方报告的原始事实，`src/` 在其上构建一套零依赖（仅用 Node 内置模块）的领域服务，
把发证版本、现场领取与对外查验接起来。启动方式：

```sh
npm test                 # 领域规则 + HTTP 端到端测试
npm run sources          # 原始资料读取服务（端口 8040）
npm start                # 发证查验服务（默认端口 8050）
```

可用环境变量 `PORT`、`SAMPLES_DIR`、`JOURNAL_PATH` 调整端口、资料目录与事件日志位置
（默认 `data/events.jsonl`，已被 git 忽略）。

### 架构

- `src/domain/` 纯函数投影与规则：授奖版本（honors）、查验号码接续（registry）、
  公开许可与披露口径（release）、代领授权与身份核对（authority）、实体件与现场交付（physical）、
  查验回执台账（verifications）。
- `src/store/journal.mjs` 追加式事件日志（内存版或 JSONL 文件版）。所有写入只追加、不改写历史；
  断网恢复后按原 `handed_at`/`reported_at` 补传，重复 `record_id` 幂等忽略。
- `src/store/store.mjs` 应用服务：写命令先在当前投影上校验，再落事件，随后重建全部投影。
- `src/http/server.mjs` 按角色分组的 HTTP 适配层。

### 关键业务规则

- 同名获奖人按内部 `recipient` 编号隔离；对某一授奖的勘名/撤回不影响同名的另一授奖。
- `amend_name` 生成接续版本与新查验号码，旧号码保留出处并标明 `successor_reference` 与完整 `lineage`；
  `revoke` 使号码仍可查效力但结论为已撤回，且不能用于新办注册；`limit_visibility` 只收窄公开许可，
  不产生新版本。
- 收回公开姓名许可后，任何号码（含旧版本页面引用）都只返回效力、不返回姓名，避免由旧页面反推身份。
- 对外视图（`/public`、`/partner`）绝不返回 recipient 内部编号、代领授权与现场核验材料；
  合作机构看到的姓名还受各自 `release_policies` 约束（本名、常用名或仅查效力）。
- 代领按 `scope`（certificate/medal/both）与实际交付时点（`handed_at`，`valid_to` 不含终止时刻）判断；
  `identity_match` 不等于授权。身份已确认但缺该物品授权时结论是 `retain_back_office`：
  保留已发生的交付并通知后台，不出第二张可当场交付的证。
- 实体件区分可拦截、已送达、已报废、状态未知；未签领旧版可暂扣，已签领旧版不按未交付处理。
  补发前所有已交付旧件必须先回收（recovered）或作废（invalidated），否则 409 拦截，防止两份现行证同时可验。
- 查验回执只增不删；勘误后按用途给出重新确认提醒（注册类重新确认、公开类改用当前号码）。

### HTTP 端点

| 角色 | 方法与路径 | 用途 |
| --- | --- | --- |
| 公众 | `GET /public/verify?reference=` | 查验号码效力、接续链与可公开姓名 |
| 公众 | `POST /public/verify` | 公开查验并登记回执（public_check） |
| 合作机构 | `GET /partner/:audience/verifications` | 历次获准查验的依据 |
| 合作机构 | `GET/POST /partner/:audience/verify` | 按本机构许可查验；注册类在撤回时被拦截 |
| 合作机构 | `GET /partner/:audience/advisories` | 需要重新确认的引用 |
| 礼宾现场 | `GET /station/physical/:ref` | 实体件状态与下一步动作（签领/退回/换证/暂扣） |
| 礼宾现场 | `POST /station/identity-checks` | 上报身份核对 |
| 礼宾现场 | `POST /station/handoffs` | 上报交付（含交付时的授权判定，支持断网补传） |
| 礼宾现场 | `POST /station/printer-states`、`/station/dispositions` | 印厂状态与回收/作废/暂扣处置 |
| 授奖秘书 | `GET/POST /secretariat/honors` | 名录与新增获奖人 |
| 授奖秘书 | `POST /secretariat/changes` | 勘名、公开许可收窄、撤回 |
| 授奖秘书 | `POST /secretariat/references`、`/policies`、`/authorities`、`/prints` | 号码、许可、授权、印刷批次登记 |
| 授奖秘书 | `POST /secretariat/reissues` | 补发（带旧件闸门） |
| 授奖秘书 | `GET /secretariat/advisories` | 全量重新确认提醒 |

