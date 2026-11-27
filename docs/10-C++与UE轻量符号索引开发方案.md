# C++／UE 轻量符号索引开发方案

- 日期：2026-11-10（Asia/Shanghai）
- 当前状态：阶段 A 验证（§11A）、阶段 B 核心索引与阶段 C 查询／管理工具及设置页（§3A、§11B）已完成，并在 ProjectH 上经真实服务只读实测。2026-11-13 已实现可选后台自动增量更新并通过整组回归（§11C）；阶段 D（关系图）仍未实施。针对性索引优先提示／工具描述也已完成并定向安装 0.7.1（§11D）；安装包／运行时验证进展见 §11C／§11D。
- 最初确认范围（2026-11-10）：先做项目＋项目插件的轻量符号索引，引擎部分按需扩展；当日仅保存方案，随后已按用户明确请求实施、验证和定向安装。
- 最初仅方案轮次不实施代码或启动后台解析。2026-11-13 的后续授权增加可选、默认关闭的后台增量更新（§11C），不建立未经用户启用且手动首建的真实项目数据库，不安排自动开发或提醒。

## 1. 目标与收益边界

现有路径索引回答“文件在哪里”。新增轻量符号索引回答“这个类、接口、声明和哪些代码有关”，让模型先定位相关符号，再读取源码。

优先优化以下任务：

1. 按完整类名／命名空间定位定义，消除同名歧义。
2. 找基类的直接或间接派生类、接口实现候选。
3. 按 UE 宏声明属性筛选反射类型、BlueprintCallable、RPC 等候选声明。
4. 找相关方法声明及可能的重写实现，减少逐个打开子类文件。
5. 用局部关系图辅助人工理解，并与模型查询共用数据。

收益不能由“索引使用率”推导。预期主要是减少无关内容、错误搜索和模型往返，不保证所有搜索更快，不承诺固定 Token 或端到端提速比例。首次解析、增量更新、磁盘写入也有成本，必须单独计量。

首版定位为**可追溯的语法级候选索引**，不是完整编译语义图。图本身不直接让模型获得信息；模型须通过有界查询工具访问同一份关系数据。

## 2. 范围与默认策略

### 2.1 默认覆盖

- UE 项目的 `Source`。
- 项目 `Plugins` 下各插件的 `Source`，识别嵌套插件目录与模块来源。
- 插件是否启用、来源模块等作为元数据；未启用插件的代码不能冒充当前构建的有效代码。
- 非标准项目布局可显式配置源码目录。
- 优先头文件声明，扩展名及是否覆盖 `.cpp` 中的类型声明在阶段 A／B 验证后确定；不为首版解析所有函数体。
- 排除生成、构建、缓存和资产目录，包括 `Intermediate`、`Binaries`、`Saved`、`DerivedDataCache`、`.git` 等；不默认索引生成头文件。

### 2.2 引擎按需扩展

- 符号索引不自动继承路径索引中的引擎 `extraRoots`。
- 尚未解析的外部父类保留原始类型名称与源码证据，标为 external／unresolved，不能静默忽略。
- 用户明确选择引擎模块或目录后才扩展解析范围；一次查类不能自动触发整个引擎解析。
- 首版需能表达外部节点和覆盖范围；实际引擎模块扩展安排在后续阶段。

### 2.3 首版不覆盖

- 完整调用图、全部函数体和运行时控制流。
- 编译器级模板实例化、复杂类型语义及条件编译后的唯一有效程序视图。
- 蓝图资产内的继承、接口实现、重写逻辑；后续另接资产元数据，不把 C++ 图称为完整 UE 图。
- 执行 UBT、启动 Unreal、编译项目或修改项目配置。

## 3A. 通用符号索引与项目类型（provider）分层（2026-11-11 采纳）

符号索引本身是**通用能力**，UE 只是其中一种“项目类型”。分三层，依赖方向单向：

| 层 | 目录 | 职责 | 是否懂 UE |
|---|---|---|---|
| 通用索引 | 阶段 B 起：存储、增量更新、查询、状态 | 与语言、项目无关 | 否 |
| 语言解析 | `lib/symbols/cpp/` | Tree-sitter 加载、类／继承／成员提取，接受外部注入的 `preprocess` | 否 |
| 项目类型 | `lib/symbols/providers/` | 源码目录、扩展名、排除规则、预处理（UE 宏遮蔽）、检测 | 仅 `unreal` |

- provider 是一个冻结对象（`id`、`label`、`language`、`version`、`extensions`、`defaultSourceDirs`、`excludeDirs`、`excludeFiles`、`maxFileBytes`、`createPreprocess`、`detect`），在 [providers/index.js](../bundles/search-index/lib/symbols/providers/index.js) 注册。现有 `unreal` 与 `cpp`（无预处理的通用 C++）。
- 新增项目类型 = 新增一个 provider；同语言复用 `cpp/`，换语言才加新的语言解析目录。通用索引代码不改。
- provider 的 `version` 写入数据库元数据，变化即强制重新解析，避免旧结果冒充新规则。
- **设置**：策略里新增可选 `symbols` 块 `{enabled, provider, sourceDirs, callMacros, identMacros}`。
  - 默认关闭；`enabled` 为真时必须选择 `provider`；`provider` 只能是已注册 id。
  - 缺省 `symbols` 的旧设置文件无需迁移，保存格式不变（界面未触碰符号设置时不写入该字段）。
  - `sourceDirs` 为工作区相对路径（拒绝 `..`、绝对路径、盘符、通配符），留空用 provider 默认目录。
  - `callMacros`／`identMacros` 为项目私有宏，限定为 C 标识符。
  - 工作区检测（如存在 `.uproject`）**只给出建议**，界面提供“使用”按钮，绝不自动启用。
- **设置页**：在“搜索索引”页新增“源码符号索引”区块：“启用源码索引”复选框 + “项目类型”下拉；选择类型后才显示源码目录与额外宏。选项来自服务端返回的 provider 列表，所以新增类型不用改界面。
- 启用源码索引**不会**触发首次解析或建库；第一次建库仍为手动（阶段 B 实现）。后续已提交快照可以由独立、默认关闭的后台自动增量更新选项维护（见 11C）。

## 3. 现有插件集成边界

采用现有 `@local/dsh-search-index` 插件的可选子系统，不替换或改变 `glob`／`grep` 的已有职责。

已核对的源码入口：

- [共享路径索引服务](../bundles/search-index/lib/service.js#L17-L46)：Host-plane 服务与工具变更事件生命周期。
- [预设内工具注册](../bundles/search-index/lib/index.js#L54-L74)：工具在启用的 preset scope 注册；bare Host row 只发布客户端。
- [bundle patch](../bundles/search-index/cordis.patch.yml#L15-L44)：现有 Host 服务与客户端挂载结构。
- [owner-only 统计接口](../bundles/search-index/lib/analytics-api.js#L18-L27)：GUI RPC 授权边界参考。
- [工作区根策略](../bundles/search-index/lib/root-policy.js#L14-L35)：工作区隔离与配置变化校验。

拟新增共享 `SymbolIndexService`，但符号索引必须有**独立源码目录策略、更新策略和统计口径**。现有路径索引对不透明修改的保守整库失效策略不能原样用于符号解析。

GUI 在现有“搜索索引”页提供“符号关系”子视图，复用原生客户端与 RPC 扩展点。不修改 DSH 安装体，不启动替代 Web server。

## 4. 架构与技术选择

数据流：源码目录策略 → 文件发现／变更检测 → 后台解析 Worker → SQLite 符号与关系库。

模型工具和局部关系图 → 共享 SymbolIndexService → 数据库 Worker 有界查询 → 符号、关系、源码位置与覆盖状态。

### 4.1 SQLite

- 优先使用运行时内置 `node:sqlite`，不是外部数据库服务器。
- 不需要启用 Windows 服务、安装服务器、开放端口或修改系统设置。
- 2026-11-10 已在实际 Desktop Electron 运行时做只读模块探测：Node `24.21.0`、Electron `44.7.0`，`DatabaseSync` 可导入。
- 该探测只证明模块可加载，未创建符号数据库；Worker 启动、并发访问、事务、迁移和打包兼容性仍须阶段 A 验证。
- 同步数据库操作放入 Worker，避免阻塞 Host 主线程；不引入需本机编译的 SQLite 扩展。
- SQLite 并非实现功能的唯一选择，选用它是为了按符号／关系快速查询与事务性增量更新，避免反复遍历大 JSON。
- 数据库存于本机 DSH 缓存／storage 目录，按工作区隔离；最终子目录和 schema 版本规范在阶段 B 固定，不写进项目仓库。

### 4.2 解析器

- 优先验证 Tree-sitter C++ 的 WASM 方案，记录依赖版本、许可证与构建／打包方式。
- 在实际 Electron 中验证 WASM 加载、资源路径、错误恢复、UTF-8 字节偏移与 Worker 兼容性。
- Tree-sitter 提供语法结构，不提供完整 C++ 语义。
- 不用简单正则承担确定的 C++ 关系解析；词法提取可用于辅助宏标签和诊断。
- 阶段 A 若 UE 宏恢复质量不足，先缩小支持范围或调整解析策略，不直接以不可靠数据开发关系图。

### 4.3 UE 宏处理

- 从原文提取 `UCLASS`、`USTRUCT`、`UINTERFACE`、`UFUNCTION`、`UPROPERTY` 等标签及必要属性。
- 如宏妨碍解析，只按词法边界进行必要遮蔽；保留 UTF-8 字节位置、换行和源码映射，禁止粗暴删除所有宏。
- `GENERATED_BODY` 等、宏生成类型、解析错误恢复区域保留诊断；不得声称完整解析了未展开的宏内容。
- 宏标签描述声明意图，不能单独证明实际运行时行为。
- 识别 UINTERFACE 与对应 I 接口的配对证据，不能仅凭 `I` 前缀认定接口。

## 5. 数据模型与查找索引

### files

规范化路径、内容 hash、解析器版本、解析状态、快照版本。按工作区内路径唯一定位；处理删除、重命名和编码异常。

### symbols

符号 ID、完整限定名、短名、种类、模块／插件来源、文件／行号、声明／定义、条件分支上下文。按完整名、短名及文件建立查找索引。

同名歧义返回候选，不强行合并。符号 ID 的版本稳定性、声明／定义关联与同名条件分支身份规则在阶段 B 明确。

### relations

直接继承／接口边、原始父类型文本、来源位置、解析状态。关系两端分别建查找索引。

仅保存直接边；间接祖先和后代按需遍历，不复制所有展开关系。外部或歧义目标保留 unresolved 状态，不能把猜测绑定为确定目标。

### methods

所属类、方法名、原始签名、限定符、显式 `override` 标记、声明位置。按所属类和方法名建立查找索引。

不复制父类方法到每个子类，不默认解析全部函数体。首版先记录声明及 override；父方法对应关系作为带证据的候选。没有写 override 不代表没有重写。重载、别名、模板和限定符不能依靠粗糙名称匹配宣称语义已确认。

### macro_tags

所属符号或声明位置、宏种类、必要声明属性。按宏种类和可筛选属性建立查找索引，保留原文位置与解析诊断。

### 元数据

记录范围配置、schema／解析器版本、构建时间、文件覆盖、失败／跳过数、未解析外部节点、条件分支和当前快照状态。

## 6. 增量更新与 I/O 控制

### 6.1 I/O 来源

- 首次建库：读取源码、解析、写入数据库，是预期 I/O 和解析 CPU 开销最大的阶段。
- 日常查询：读取相关数据库页，缓存可减少磁盘读取，但不是零 I/O 保证。
- 增量更新：读取变化文件、更新符号及关系；删除、重命名和关系重新关联也有成本。
- 后台维护：文件状态检查、事务日志和检查点均可能产生 I/O。

后台 Worker 只能避免堵住 GUI／Host 主线程，不能消除磁盘 I/O，也不能保证与编译、编辑器没有资源竞争。

### 6.2 控制策略

- **首次建库手动触发**，不在启动 DSH 时默认全盘扫描。
- 建库与更新限制并发，提供暂停／继续／取消能力；具体并发、缓存和限额通过阶段 A 的测量确定。
- 合并短时间的连续编辑，按文件 hash 增量解析，批量事务提交，避免每次保存都重建整库。
- 显式 write／edit 按文件失效；shell 等不透明修改触发目录级变更检查。
- watcher 与周期性校验结合，避免高频全目录轮询，处理外部编辑、删除、重命名及 watcher 漏报。
- 控制检查点和维护频率、事务日志增长；数据库优先放本机缓存，不推荐网络盘或云同步目录。
- 大规模切分支或变更源码范围后可重建，但须先标记未就绪／陈旧状态。

### 6.3 一致性与取消

- 事务或新快照切换发布更新，查询不读半成品。
- 已有快照可显式标记 `stale`／`updating` 后提供；首次未建好返回 `not-ready`，不是“无结果”。
- 查询取消只取消该调用的等待，不中止其它会话共享的构建。
- 服务卸载、明确取消构建或超时才终止后台任务；保留已提交快照。
- 文件变化后的源码跳转须提示版本可能不同，不静默把旧行号当作最新定位。

## 7. 拟新增工具与返回协议

工具名是方案名，未注册或实现。

### symbol_query

动作：`find`、`bases`、`derived`、`interfaces`、`methods`、`overrides`。

- 按符号 ID 查询关系；短名查询先消歧。
- 支持命名空间、模块、宏标签等过滤。
- overrides 返回候选、来源证据和覆盖缺口，不把语法候选称为精确语义结果。
- 默认返回符号、直接关系、文件／行号、快照版本、解析状态、外部节点和分页提示，不返回函数体或整张图。
- 建议默认 50 项、最多 200 项，继承展开深度最多 6，inline 输出最多 12 KiB；这些是待验证设计上限，不是已测能力。
- 输出超限须说明截断／分页，不能把有限结果宣称为全部派生类。

### symbol_index

动作：`status`、`refresh`、`rebuild`、`cancel`、`clear`；另提供暂停／继续的管理能力，具体动作命名在实现时统一。

- 范围扩展通过明确配置或确认完成。
- 管理动作沿用现有审批及文件策略，不能因缓存操作而绕过权限规则。
- 只在 standard／UE 等启用的预设作用域注册；不新增竞争性的全局工具。
- 原 `glob`、`grep`、`search_index`、`log_evidence` 继续可用。

## 8. GUI、权限与统计

### 局部关系图

在现有搜索索引页增加“符号关系”子视图：

- 类名搜索与同名消歧。
- 父／子方向按需展开，接口和宏筛选。
- 源码位置跳转、外部节点、歧义和解析诊断。
- 类级关系默认展示；方法细节在选中后按需获取。
- 建议默认最多 150 个图节点，其余分页或继续展开，避免全引擎大图。
- 与模型查询共用服务；主题配色、图例、暗浅主题和窄容器适配沿用原生客户端风格。
- 明示 `not-ready`、`stale`、`updating`、部分覆盖和失败状态。

### 安全

- GUI RPC 采用 owner-only、严格请求校验、工作区隔离和有界结果。
- 所有源码读取遵守现有文件访问策略；不能复用缓存绕过对源码或索引元数据的访问限制。
- 源码关系、签名与路径也属本地敏感数据，不外传、不开放公共接口。

### 统计

- 符号查询与 glob 路径索引使用率分开。
- 分别记录查询、解析、更新／等待耗时、结果数、覆盖状态和失败／取消。
- 不将“用了符号索引”展示为“节省了 x% 时间或 Token”。

## 9. 开发阶段与交付门槛

### A. 可行性验证（建议下一步只实施这一阶段）

临时样本验证 WASM 解析、UE 宏恢复、SQLite Worker、UTF-8 行号、依赖许可证和安装包资源。测解析成本、内存与 I/O；不修改真实项目，不启动 UE 或项目编译。

完成条件：实际 Desktop 中加载与 Worker 可用；人工样本可追溯；宏恢复边界清楚。若不满足，先调整解析或范围，不跳过门槛直接做图。

### B. 核心索引

实现源码策略、版本化 schema、类／命名空间／直接继承／接口／宏标签、方法声明、增量更新、快照与诊断。

完成条件：正确性、生命周期、删除／重命名／切分支及工作区隔离测试通过。

### C. 查询工具

实现有界查询、管理工具、消歧、来源证据和候选重写查询，接入真实 ToolRuntime。

完成条件：实际工具调用、取消、输出上限与跨工作区隔离验证通过；先确认查询有用，再做图。

### D. 局部关系图

复用查询接口实现局部展开、源码定位、颜色图例和状态提示。

完成条件：暗浅主题、窄容器、图规模上限、RPC 授权与资源加载验证通过。

### E. 对照与发布

在授权范围内只读测试真实项目；评估首次建库、连续编辑、与编译并行时的资源竞争以及搜索对照。

验证 source／installed、依赖和配置保真、缓存迁移与回滚。仅定向更新该插件，不更改无关包、配置或工具。后端与包更新遵守完整退出／重开 Harness 的边界，不承诺仅刷新即可生效。

### 后续：引擎与精确语义

核心查询证明有收益后，再加显式引擎模块扩展与缓存。Clang／语言服务精确重写解析、蓝图关系另立范围，不塞进首版。

## 10. 验收计划

### 正确性

人工标注样本覆盖多重继承、命名空间同名、U／I 接口、宏、重载、限定符、条件分支、坏语法、别名和模板边界。支持范围内不漏已标注关系；不支持／不确定必须报告，不伪造完整性。

### 源码可追溯

每条关系可回到声明位置。验证中文、CRLF 和宏遮蔽后的 UTF-8 字节／行号映射。源文件已变时提示核实，不静默跳到错误行。

### 更新与隔离

验证新增、编辑、删除、重命名、外部修改、切分支、并发、取消、暂停与恢复。不泄漏其它工作区，不读部分提交，不把 stale／not-ready 当无结果。

### 性能与 I/O

同机器测量首次建库、单文件增量、连续保存、内存峰值、数据库大小、读写字节、暖查询及 Host 端到端耗时。额外覆盖与编辑器／编译并行的资源竞争；此验收不能默认启动 UE 或新编译，具体场景需另获授权。

暖态有界数据库查询 p95 不超过 100 ms 作为初始目标，不是已测承诺。大后代集合验证分页、深度、图节点和输出上限。测量并明确数据集、缓存状态、并发和范围，不把 Worker 的快速返回等同整体任务快。

### 搜索收益

对照“找派生类／接口实现／重写候选”任务，保持范围和可验证结果一致。分别记录工具耗时、模型回合、返回字节；有 usage 才比较实际 Token，并区分缓存。建库成本单独报告，不用字节或命中率代替 Token。

### 回归与发布

原 glob／grep／日志证据／统计接口不退化；实际 Electron、ToolRuntime、GUI HTTP 授权和客户端资源加载均验证。索引或解析器失败仍可使用原搜索工具。

## 11. 主要风险及应对

- UE 宏造成语法恢复误判：阶段 A 用真实形态样本验证；保留错误范围和证据，必要时缩小覆盖。
- 复杂 C++ 无法可靠关联：区分 declared／candidate／unresolved 与语义确认，不靠名称相似绑定。
- 数据量和维护成本膨胀：只存直接边，不复制继承展开，不默认保存函数体；按字段建查找索引、有界查询。
- 编辑或编译资源竞争：手动首次建库、限制并发、增量与批量提交、暂停控制；实测而非保证零影响。
- 外部编辑／切分支导致陈旧：watcher 加校验，显示快照状态和覆盖，不冒充新鲜。
- 引擎范围自动膨胀：源码策略独立，明确扩展，不默认解析全引擎。
- 为展示大图反而增加 Token：图和查询共用数据，但模型只接收相关结果，不接收整图。

## 11A. 2026-11-11 评审与阶段 A 实测（修订项）

### 实测结论（Desktop Electron 44.7.0 / Node 24.21.0，ProjectH 只读，未建正式库）

- `node:sqlite` 3.53.4 可在 `worker_threads` 内建库、事务写入、WAL、只读再打开；单次主键／索引点查约 0.1 ms，库 4.3 MB（`Source` 约 2 万个符号）。
- `web-tree-sitter@0.25.10` + `tree-sitter-wasms@0.1.13` 的 `tree-sitter-cpp.wasm`（ABI 14）可在 Electron Worker 内加载，初始化约 10 ms；wasm 共约 4.9 MB。许可证：web-tree-sitter MIT、tree-sitter-cpp MIT、tree-sitter-wasms Unlicense。
- 未遮蔽宏时 Tree-sitter 对 UE 头文件恢复很差（类体整段落入 ERROR）。**等长空白遮蔽**宏后，行号与偏移与原文 1:1，样本全部正确（多重继承、命名空间、U／I 接口、`WITH_EDITOR` 条件、模板、坏语法后恢复）。
- `ProjectH/Source` 8692 个头文件 57 MB：解析＋写库 14.4 s（约 600 文件/s），Worker RSS 约 300 MB；`Plugins` 7374 个、68.6 MB：约 22 s。
- 反射类型召回：`UCLASS/USTRUCT/UINTERFACE` 共 10990 个，未提取 7 个（0.06%）。
- 仍有语法错误标记的 UE 头文件：遮蔽语句宏前 19%，之后约 14%（1212/8653）。多为项目私有宏（如 `J3_INIT_VALUE(0)`）、Slate `SLATE_BEGIN_ARGS` 块等，不影响类／继承提取，但必须在诊断中报告。

### 对原方案的修订

1. **宏遮蔽是关键路径，且需可配置。** 内置 UE 宏表，另允许在源码策略中追加项目私有的“调用型／标识符型”宏（已在 `mask.js` 预留 `callMacros`／`identMacros`）。诊断按文件记录 ERROR／MISSING 行，不把有错误文件的结果宣称为完整。
2. **默认排除要加固。** 仅排除 `Intermediate` 等不够：`Source` 下混有 `.pb.h`（protobuf 生成，单文件可达 9000+ 错误节点）、`lib/clang/include`、第三方 SDK、iOS 头文件。默认增加排除：`ThirdParty`、`*.pb.h`、`*.generated.h`、`lib`、`Third`、`Include`（vendored SDK）及大于 1 MB 的头文件（可配置），并在 `files` 表记录 `skipped_reason`。
3. **条件分支身份规则落定。** 用 `preproc_if/ifdef` 栈记录 `condition` 文本，同一符号在不同分支不合并；成员方法带 `condition`。
4. **不用 `override` 作为重写的唯一证据。** UE 的 `_Implementation`／`_Validate`、`UFUNCTION(BlueprintNativeEvent)` 需单独标签；`overrides` 候选依据：同名＋参数个数＋`override/virtual`，并返回 confidence。
5. **索引粒度调整。** 只存类／结构／枚举与直接基类、带反射标签的成员及全部方法声明；普通字段不存，库体积更可控。
6. **范围收窄首版查询。** 先实现 `find / bases / derived / interfaces / methods / overrides`；GUI 图（阶段 D）在查询证明有用之前不动。
7. **性能口径。** “暖查询 p95 ≤ 100 ms”已用点查验证余量很大；真正需要门槛的是首次建库（`Source`+`Plugins` 预计 40–60 s、RSS 约 300–400 MB），所以必须手动触发、可取消、可显示进度。
8. **打包。** wasm 和 `tree-sitter.js` 放在 `lib/symbols/vendor`，且需加入 `package.json` 的 `files` 列表（当前只含 `lib/**/*.js`，不会带上 `.wasm` 与许可证文件）；这是进入阶段 B 前的必须改动。
9. **GUI 依赖的是阶段 C 的服务边界。** 不新增竞争性的工具名，仍复用现有 `searchIndex` 预设注入（standard／ue）。

### 已落盘的阶段 A 代码（未接入任何服务、未注册工具；设置策略与设置页已就绪，见 §3A）

- [`lib/symbols/providers/unreal-mask.js`](../bundles/search-index/lib/symbols/providers/unreal-mask.js)：UE 宏遮蔽与标签提取（项目类型相关）。
- [`lib/symbols/cpp/extract.js`](../bundles/search-index/lib/symbols/cpp/extract.js)：类／结构／枚举／基类／成员／条件提取（语言通用）。
- [`lib/symbols/cpp/parser.js`](../bundles/search-index/lib/symbols/cpp/parser.js)：wasm 加载。
- `lib/symbols/cpp/vendor/`：wasm 与许可证。
- 探针脚本在 `.verification-artifacts/symbol-spike/probes/`（被 `.gitignore` 忽略，不入库）。

## 11C. 可选后台自动增量更新（2026-11-13；已实现并回归）

- 策略新增 `symbols.autoUpdate` 布尔值，缺省 `false`，兼容已有设置；设置页独立勾选并自动保存。源码索引关闭时不监测、不解析。第一次建库、清库后的首次建库仍由用户明确触发。
- 已有已提交快照且开关启用时，后台每 30 秒在独立 Worker 检查配置源码范围内的路径／大小／mtime 元数据，不读取文件内容、不加载解析器；对新增、删除、重命名和外部 IDE 保存／切分支的可见变化，延迟 2 秒合并后调用已有增量建库。Harness 修改工具与配置保存可提前请求检查；检查无变化不解析。检测精度与既有增量判断一致，保留大小和 mtime 的内容变更不保证检出。
- 检查与建库同一工作区不重叠、不重复启动；建库期间变化不丢失，完成后复检。后台检查不阻塞 Host 事件循环和符号查询；更新时查询仍读取上一已提交快照并带 `updating` 状态。
- 源码目录／排除目录的保存变更需进入范围失效判断，不能仍被当作 `ready`；范围调整沿用增量增删，不因仅修改目录而把所有文件重新解析。provider／宏／解析器版本变化仍全量重解析。发现阶段拒绝配置根中的符号链接／junction，任何非缺失遍历错误令整次检查／建库失败，不能把未遍历成功的文件视为已删除。
- 取消同时清理待执行调度，避免同一批变化立即重试；失败也抑制同批次无限重试。新的变化、重新启用或手动建库可恢复。关掉自动更新清理监测和已排队任务，并停止自动发起的建库；手动建库不因关掉该开关而取消；关闭源码索引或使 provider 失效则停止所有建库并等待释放。清库／服务卸载停止所有关联任务并等待 Worker 释放数据库句柄。
- Host 启动恢复已保存工作区的自动更新，不依赖设置页保持打开。状态 RPC 提供自动更新开关、检查中／排队／更新中／暂停状态、最近检查与预计更新时刻，及错误说明。后台建库不是用户的 `symbol_index` 工具调用，不伪造会话访问统计。
- 验证：默认关闭和首次不自动建库；真实 Worker 的外部增删改／恢复后离线变化；配置范围变化；防抖、多修改、建库中变化；取消／失败抑制；禁用／清除／卸载释放；旧快照并发查询；真实 Gateway 的策略兼容与开关立即保存；客户端窄屏／双语和安装产物一致性。

### 实现与回归证据

- [服务](../bundles/search-index/lib/symbols/service.js#L132-L242) 负责策略生命周期、独立检查及调度；[元数据检查](../bundles/search-index/lib/symbols/monitor.js) 与 [检查 Worker](../bundles/search-index/lib/symbols/monitor-worker.js) 不加载解析器或读取源码内容；[范围签名](../bundles/search-index/lib/symbols/scope.js) 单独持久化，旧快照可安全增量迁移。
- 整组实际执行 **200 项 PASS、0 失败、0 跳过**（Node 标准／真实服务回归 180 项＋Electron SQLite／WASM 20 项）。其中 [自动更新运行时](../tests/run-symbol-auto-update.mjs) 用真实 Electron、Cordis Proxy 和检查／建库 Worker 覆盖 18 个生命周期场景；既有手动建库运行时保持 16 个场景通过。
- [客户端回归](../tests/search-client.test.mjs) 53 项通过，包括 autoUpdate 严格校验、默认关闭、立即保存、开关在途反转的 revision 串行化、未完成路径草稿保护、旧 Host 禁用、排队／检查取消、暂停／错误展示。真实 [Gateway 回归](../tests/run-settings-api.mjs#L104-L122) 验证 `true` 保存落盘、legacy 省略归一为 `false`、非布尔拒绝、立即协调且不首次建库。
- 设置区的中／英文、深／浅色、390／1280 px 共 8 个隔离浏览器场景通过；原会话统计页 6 个视觉场景通过。截图是示例数据的 React SSR／Chrome 验证，不是已登录生产 GUI 证据。未启动替代 GUI 服务，未在真实项目创建自动索引库。

### 定向安装与验收边界

2026-11-13 使用 `bootstrap.ps1 -Profile desktop -SelectedBundles '@local/dsh-search-index'` 定向从 **0.6.1 升级到 0.7.0**，源码预检和安装后真实 Desktop 加载器／工具目录／客户端图验证通过。安装后的 18 个关键运行时文件 SHA-256 与源码一致，package manifest 语义一致；同次备份 `20261113-115210-f865a79420474fc79c20682b5f7ea4bd` 对照证明未选中依赖、bundle 顺序、UE-tools 和两份用户配置不变。

使用实际安装目录再次执行真实 Electron 服务回归，自动更新 18 场景、符号工具 14 场景及既有统计／HTTP Gateway／索引外目录功能均通过。所有源码与数据库仍限临时 `DSH_HOME`／测试工作区。当前 GUI 的未认证探测为 HTTP 401，不能据此宣称已登录页面已更新；没有 `dev:web` watcher，也不能承诺 HMR。需用户**完全退出 Desktop（含托盘）后重新打开**，再进入「设置 → 搜索索引」勾选「后台自动增量更新」。开关默认关闭，已有配置不被擅自启用；生产 GUI 的重启后人工视觉复核仍待用户操作。

## 11D. 针对性索引优先规则（2026-11-13；已实现并定向安装）

本次仅加强模型可见的 scoped 系统提示与工具描述，不添加执行门禁、不拦截 `grep`、不自动替模型发查询。未知文件中的 C++／UE class、struct、enum 定位先 `symbol_query find`；基类、派生类、接口、成员声明、覆写候选及反射标签先相应 action，同名先消歧。返回位置后必须读源码确认；已知文件直接读，函数体／调用点／字符串／日志使用文本检索，不重复查询已定位且未变化的目标。

`disabled/not-ready` 说明原因后回退，不自动首次建库；零结果仅限快照覆盖范围，缺失／歧义／索引外目标可限定范围回退。`stale/updating` 仍可用于定位，但不能当作最新源码事实。提示只在当前 scope 存在 `symbol_query` 时出现；旧 Host／不挂载该工具的模式不能得到不可用工具指令。`grep` 描述采用“when available”的条件说明，保留正常文本搜索。

实现落点：[scoped 提示](../bundles/search-index/lib/efficiency.js#L21-L29)、[symbol_query 描述](../bundles/search-index/lib/symbols/tool.js#L101-L117)、[grep 描述](../bundles/search-index/lib/grep.js#L158-L166)。没有修改查询／解析／调度行为。测试补充 [visibility／路由／回退／预算](../tests/efficiency.test.mjs)、[实际加载器及 wire descriptions](../scripts/diagnose-runtime.mjs#L148-L180)、[真实工具目录断言](../tests/run-symbol-tools.mjs#L67-L78)。非符号提示保留 2500 字符上限；含符号规则的提示单独限制为 3600 字符，不改变上下文压缩阈值。

定向回归 15 项通过；完整回归 **194 Node＋20 Electron SQLite＝214 项通过，0 失败／跳过**，包含实际 Desktop 的 standard／UE 系统提示与工具 wire descriptions 检查、bare Host 无泄漏。`git diff --check` 通过。客户端构建完成；从 0.7.0 定向升级到 **0.7.1**，源码预检和安装后真实加载器均通过。两种 preset 的效率提示为 3117 字符；验证没有执行门禁。

同次安装备份 `20261113-151707-e6b955c1c0824040879c1b29233c00a4` 对照证明未选中依赖、bundle 顺序、UE-tools、两份用户配置不变；19 个关键运行时文件（含本次修改的效率提示、grep、symbol_query）SHA-256 与源码一致，manifest 语义一致。安装目录的真实符号工具 14 场景、后台更新 18 场景及统计／HTTP Gateway／索引外目录回归再次通过。未提交 Git，未首次构建真实项目索引，未启动替代 GUI 服务。

自动测试证明规则真实注入，不等于模型在所有任务中必然遵守；本次不声称未经执行的模型调用顺序实测。现有 GUI 进程尚需用户完全退出 Desktop（含托盘）并重新打开才能加载包更新，之后的新任务按 scoped 工具可见性接收规则；没有宣称当前已登录页面已热更新。

## 11B. 阶段 B／C 实施记录（2026-11-11）

### 已实现

| 模块 | 文件 | 说明 |
|---|---|---|
| schema | [schema.js](../bundles/search-index/lib/symbols/schema.js) | `files / symbols / bases / members / macro_tags / meta`；关系只存“源码里写了什么”（名称＋限定符），解析在查询时做 |
| 文件发现 | [discover.js](../bundles/search-index/lib/symbols/discover.js) | 只遍历配置的源码目录；不跟符号链接；跳过的文件带原因入库 |
| 索引器 | [indexer.js](../bundles/search-index/lib/symbols/indexer.js) | 单事务提交；mtime＋大小快速判断，其次内容 hash；删除／重命名；配置签名变化触发全量重解析；取消即回滚 |
| Worker | [worker.js](../bundles/search-index/lib/symbols/worker.js) | `SharedArrayBuffer` 取消标志，文件之间检查；进度节流 |
| 服务 | [service.js](../bundles/search-index/lib/symbols/service.js) | `symbolIndex` Host 服务：状态机 `disabled / not-ready / building / ready / stale / updating`；默认编辑只标记过期；可选后台增量见 11C；调用方取消只停止等待；服务卸载会等 Worker 释放数据库句柄 |
| 查询 | [query.js](../bundles/search-index/lib/symbols/query.js) | `find / bases / derived / interfaces / methods / overrides`；上限 50／200、深度 6、内联 12 KiB；同名歧义返回候选 |
| 工具 | [tool.js](../bundles/search-index/lib/symbols/tool.js) | `symbol_query`、`symbol_index`（status / build / cancel / clear），与 `glob`／`grep` 同作用域注册 |
| 设置页 | `client/index.js` | 启用开关、项目类型、源码目录、额外宏；状态、进度、建库／取消／清除按钮 |

补充约定：

- 关系解析三态：`resolved`（唯一匹配）、`ambiguous`（多个候选，全部列出）、`external`（索引外，保留原文）。从不猜测绑定。
- `overrides` 只给语法候选：按“名称＋参数个数＋virtual／override”，并识别 UE 的 `_Implementation`／`_Validate`；每条带 `confidence` 与 `evidence`，参数个数不同的重载不作为候选。
- U／I 接口配对只是命名约定候选，仅当 U 侧确有 `UINTERFACE` 才标记 `confirmedUinterface`。
- 服务缺失（旧 patch）时，工具不注册、设置页不显示控件，不影响既有功能。
- 查询对 `disabled`／`not-ready` 抛带错误码的错误，而不是返回空列表；“没找到”的回答明确限定为“仅限已索引目录”。
- 建库进度分 `discover / parse / commit`；Worker 同阶段按 200 ms 节流，但阶段切换总会发送，快速／无变化／空目录更新也保留阶段。`done` 是已完成文件数。
- 状态与设置 RPC 保留活跃建库的 `startedAt`（Unix 毫秒）及单调时钟计量的 `progress.elapsedMs`；完成／取消／失败后清空活跃进度。已提交快照的 `lastPass` 保留 `ms / parsed / unchanged / removed`；`ms` 从索引器初始化起计量，采样于提交前，不含 COMMIT／checkpoint，返回统计与持久化统计一致；活跃 `elapsedMs` 另含 Host 目录准备与 Worker 初始化，不把两者当同一口径。
- 设置页的源码配置自动保存：开关／项目类型立即保存，文本停顿 500 ms、失焦或离开设置区时保存。保存仅包含源码字段与已保存的路径配置，不提交未完成的路径索引草稿；保存中继续编辑会按返回的新 revision 接着保存。校验／Host 拒绝不会丢弃草稿；保存不触发首次建库，已有快照且选择后台更新时可按 §11C 自动增量。手动建库先等候源码保存完成，无需额外保存按钮。
- 设置页每秒独立读取状态，建库 RPC 等待期间也刷新；显示阶段、已完成／总文件、已用时及上次建库的解析／未变化／移除计数。取消按钮位于禁用 fieldset 外。瞬间完成的阶段可能来不及显示，Worker 发出阶段不等于 GUI 逐阶段回放。
- 会话「搜索索引」标签页增加源码查询概览，独立记录 `symbol_query` 的调用、快照使用（含零结果）、有结果／失败／取消、累计耗时和 `symbol_index` 管理调用。源码查询进入实际快照回调才记为 `symbols`，不污染路径索引使用率；目录采用已提交源码快照范围，不把候选文件当作读取。明细与筛选含操作／符号／方法／provider／快照状态，升级前记录不回填；详见 [会话统计规范](09-会话搜索索引统计.md)。
- cleanup 覆盖目录准备／Worker 创建失败、超时、立即取消及服务卸载：取消标志在首个异步等待前挂载；等待 Worker 释放 SQLite 后才返回，初始化失败也关闭索引器句柄。取消保留上一快照；超时／卸载原因不被后续取消掩盖。

### 后端状态／时长回归（2026-11-11）

实际 Desktop Electron 44.7.0／Node 24.21.0，以 `ELECTRON_RUN_AS_NODE=1` 执行 [symbol-index.test.mjs](../bundles/search-index/test/symbol-index.test.mjs)、[symbols.test.mjs](../bundles/search-index/test/symbols.test.mjs)、[run-symbol-service.mjs](../tests/run-symbol-service.mjs) 与 [run-settings-api.mjs](../tests/run-settings-api.mjs)。覆盖阶段切换、提交耗时一致性、增量计数、真实 Cordis Proxy／Worker 的取消／超时／失败／卸载 cleanup，以及设置 RPC 的状态字段保真。数据库与源码样本仅在临时 `DSH_HOME`／临时工作区，不启动替代服务。客户端回归覆盖自动保存、并发编辑／revision、校验及 Host 错误、切换工作区／卸载 flush、建库等待保存、建库中独立轮询、禁用字段集外的取消按钮、双语文字及浏览器 timer receiver；真实 Typert Gateway 验证自动保存落盘且不提交未完成的路径草稿。安装后仍需完全退出并重开 Desktop，在真实 GUI 中复核视觉布局。

### ProjectH 真实实测（只读；数据库在临时 `DSH_HOME`；经真实服务与 Worker）

| 指标 | 结果 |
|---|---|
| 首次建库 `Source`＋`Plugins` | 约 26–29 s；解析 15805 个头文件；Worker 内存约 280–320 MB |
| 数据库大小 | 65.6 MB（33861 个符号、16351 条基类边） |
| 无变化的增量更新 | 0.5–0.6 s（扫描 15805 个文件，0 个重新解析） |
| 暖态 `find`＋`bases` 组合 p95 | 约 0.2–0.3 ms |
| `derived`（268 个直接子类，深度 6） | 约 24 ms |
| 按 `UCLASS:Blueprintable` 筛选（994 个） | 约 19–23 ms |
| 跳过的文件 | 62（`*.pb.h`、过大文件）；失败 0 |
| 含语法错误的文件 | 3046 / 15805（19%，含 MISSING 节点；阶段 A 的 14% 口径不含 MISSING） |
| 带编码问题（U+FFFD）的文件 | 24 |
| 无法在索引内解析的基类 | 7679 / 16351（47%）：多为引擎类（`UObject`、`FTableRowBase`…），按 external 报告 |

解读与待办：

- 性能满足方案目标（暖查询 p95 远低于 100 ms；首次建库不到 30 s）。
- 47% 基类为 external 是预期结果：引擎未纳入范围；引擎模块按需扩展仍属后续阶段。
- 19% 文件有语法错误标记：这些文件的类提取通常仍可用，但查询结果会标出 `fileHasParseErrors`。继续降低需要按项目收集私有宏（设置页已支持额外宏）。
- 未做：与编辑器／编译并行时的资源竞争测试；搜索收益（模型回合、Token）对照；`.cpp` 中类型声明的覆盖。

### 仍未实施

- 阶段 D 局部关系图；阶段 E 的缓存迁移／回滚验证及真实 GUI 视觉验收。2026-11-11 已运行安全 bootstrap，源码快照预检与 installed 快照的真实 Electron loader／设置客户端图验证通过；现有 Desktop 仍须完全退出并重开后加载新插件。
- 引擎范围扩展、蓝图关系、Clang 精确语义。
- WASM 已按决定 vendoring 到工作树（未被 `.gitignore` 忽略）；本轮未创建 Git commit。

## 12. 下一步入口

1. 运行 `.\bootstrap.ps1 -Profile desktop -SelectedBundles '@local/dsh-search-index'`，完全退出并重开 Desktop，在“搜索索引”页勾选“启用源码索引”→ 选“UE 项目”→ 等待自动保存状态 → “建立源码索引”，确认界面与进度。
2. 在 ProjectH 上用 `symbol_query` 做几次真实任务对照（找派生类／接口实现／重写候选），记录回合数与返回字节，评估是否值得做阶段 D。
3. 根据 `filesWithParseErrors` 高的目录补充项目私有宏（如 `J3_INIT_VALUE`）以降低错误率。

未安排无人值守开发或提醒。
