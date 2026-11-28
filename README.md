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
