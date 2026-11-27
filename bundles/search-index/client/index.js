const React = require('react');
const { z } = require('zod');
const h = React.createElement;
const NS = 'settings.searchIndex';
const CSS = typeof __SEARCH_INDEX_CSS__ === 'string' ? __SEARCH_INDEX_CSS__ : '';
const CSS_TOKEN = '@local/dsh-search-index/settings.css';

const en = {
  title: 'Search index', description: 'Configure the workspace file-path index. Saving or refreshing does not build an index.',
  workspace: 'Workspace', knownWorkspaces: 'Known workspaces', workspacePath: 'Absolute workspace path', openWorkspace: 'Open workspace',
  hostWorkspace: 'The initial workspace is the host working directory, not necessarily this conversation’s workspace.',
  extraRoots: 'Additional roots', extraRootsHint: 'One absolute directory per line, up to 32. The workspace itself is always included.',
  excludes: 'Excluded directories', excludesHint: 'One directory name per line, up to 64; not paths or glob patterns.',
  ttl: 'Index TTL (seconds)', ttlHint: '1–86,400 seconds. Expiry marks the index stale; it does not automatically rebuild it.',
  save: 'Save configuration', refresh: 'Refresh status', rebuild: 'Rebuild index', clear: 'Clear index', cancel: 'Cancel build',
  reading: 'Reading…', saving: 'Saving…', rebuilding: 'Building…', clearing: 'Clearing…', cancelling: 'Cancelling…',
  dirty: 'Unsaved changes. Refreshing status preserves your edits.', saved: 'Configuration saved. Rebuild explicitly to update the indexed roots and exclusions.',
  rebuildNeeded: 'The saved configuration differs from the index. Rebuild to apply it.', readonly: 'Read-only: only the host owner can change index settings.',
  status: 'Index status', indexed: 'Indexed', notIndexed: 'Not indexed', building: 'Build in progress', stale: 'Stale', fresh: 'Fresh',
  matches: 'Configuration matches', differs: 'Configuration differs', configuredRoots: 'Configured roots', actualRoots: 'Actual indexed roots',
  missingRoots: 'Missing roots', none: 'None', fileCount: 'Files', bytes: 'Index size', builtAt: 'Built at', buildMs: 'Build duration',
  updatedAt: 'Status checked at', unavailable: 'Unavailable', seconds: 's', byteUnit: 'bytes',
  sharedIndex: 'Standard and UE tools share this index.', standardNotApplied: 'Standard tool integration is not active:', ueIndex: 'UE tools use this index.',
  discardConfirm: 'Discard unsaved index settings and switch workspace?', clearConfirm: 'Clear the selected workspace’s index? Files and saved configuration will not be deleted.',
  'error.workspace': 'Enter an absolute workspace path without control characters (up to 4,096 characters).',
  'error.roots': 'Additional roots must be absolute paths without control characters (up to 32 paths, 4,096 characters each).',
  'error.excludes': 'Excluded directories must be names, not paths or patterns (up to 64 names, 128 characters each).',
  'error.ttl': 'TTL must be between 1 and 86,400 seconds, with millisecond precision.',
  'error.remote': 'The index request failed.', 'error.response': 'The host returned an invalid index view.',
  symbols: 'Source symbol index', symbolsEnable: 'Enable source index', symbolsProvider: 'Project type',
  symbolsProviderNone: 'Choose a project type…',
  symbolsHint: 'Beyond the path index, parse classes, inheritance and declarations for one project type. While off, no file is parsed. The first build is manual; later updates can run automatically.',
  symbolsAutoUpdate: 'Background automatic incremental updates',
  symbolsAutoUpdateHint: 'Off by default. After the first manual build, check source paths, sizes and modification times every 30 seconds; merge changes for 2 seconds before updating. Queries keep using the previous snapshot. No monitoring while the source index is off.',
  symbolsAutoUnavailable: 'This host does not support automatic updates yet. Fully restart Desktop after updating; the toggle is unavailable until then.',
  'error.symbolsAutoUpdate': 'Automatic updates must be enabled or disabled with a boolean value.',
  symbolsAutoStatus: 'Automatic updates', symbolsAutoLastCheck: 'Last background check', symbolsAutoNext: 'Scheduled update',
  symbolsAutoError: 'Background check / update error:',
  symbolsAutoPaused: 'This batch is paused. A different change, re-enabling automatic updates, or a manual build can resume it.',
  'symbolsAutoState.off': 'Off', 'symbolsAutoState.waiting-first-build': 'Waiting for the first manual build',
  'symbolsAutoState.idle': 'Monitoring', 'symbolsAutoState.checking': 'Checking source changes',
  'symbolsAutoState.scheduled': 'Update queued', 'symbolsAutoState.updating': 'Background update running',
  'symbolsAutoState.paused': 'Paused', 'symbolsAutoPause.cancelled': 'Cancelled', 'symbolsAutoPause.failed': 'Failed',
  symbolsDetected: 'This workspace looks like:', symbolsUse: 'Use',
  symbolsDirs: 'Source directories', symbolsDirsHint: 'One workspace-relative directory per line, up to 32. Leave empty to use the project type defaults:',
  symbolsCallMacros: 'Extra call-style macros', symbolsCallMacrosHint: 'One macro name per line, used as NAME(...). Masked before parsing (project-private macros).',
  symbolsIdentMacros: 'Extra identifier macros', symbolsIdentMacrosHint: 'One macro name per line, a bare decorating identifier. Masked before parsing.',
  'error.symbolsProvider': 'Choose a project type before enabling the source index.',
  'error.symbolsDirs': 'Source directories must be workspace-relative, without .. , absolute paths or globs (up to 32).',
  'error.symbolsMacros': 'Macro names must be C identifiers (up to 64 names, 64 characters each).',
  symbolsBuild: 'Build source index', symbolsBuilding: 'Parsing…', symbolsCancel: 'Cancel parsing / update', symbolsClear: 'Clear source index',
  symbolsClearConfirm: 'Clear the selected workspace’s source symbol index? Project files and saved configuration will not be deleted.',
  symbolsAutoSave: 'Source settings save automatically. Text fields save after a short pause or when you leave the field.',
  symbolsSaving: 'Saving source settings…', symbolsSaved: 'Source settings saved.', symbolsPending: 'Source settings have not been saved yet.',
  'symbolsProvider.unreal': 'Unreal Engine project', 'symbolsProvider.cpp': 'Generic C++ project',
  symbolsElapsed: 'Elapsed', symbolsDuration: 'Last build duration', symbolsParsed: 'Parsed this pass', symbolsUnchanged: 'Unchanged', symbolsRemoved: 'Removed',
  'symbolsPhase.start': 'Starting', 'symbolsPhase.discover': 'Discovering source files', 'symbolsPhase.parse': 'Parsing source files', 'symbolsPhase.commit': 'Committing snapshot',
  'symbolsState.disabled': 'Off', 'symbolsState.not-ready': 'Enabled, not built yet', 'symbolsState.building': 'First build running',
  'symbolsState.ready': 'Ready', 'symbolsState.stale': 'Stale (files or settings changed)', 'symbolsState.updating': 'Updating (still serving the previous snapshot)',
  symbolsFiles: 'Files parsed', symbolsSymbols: 'Symbols', symbolsSkipped: 'Skipped', symbolsErrors: 'Files with parse errors', symbolsSize: 'Database size',
  symbolsMissing: 'Missing directories', symbolsBuiltAt: 'Built at', symbolsProgress: 'Progress', symbolsConfigChanged: 'Settings differ from the snapshot; build again to apply them.',
  symbolsLastError: 'Last failure:', symbolsManual: 'The first build is always manual. Without automatic updates, later builds are manual too. The first parse of a large project can take over a minute.'
};
const zh = {
  title: '搜索索引', description: '配置工作区文件路径索引。保存配置和刷新状态都不会自动建立索引。',
  workspace: '工作区', knownWorkspaces: '已知工作区', workspacePath: '工作区绝对路径', openWorkspace: '打开工作区',
  hostWorkspace: '初始工作区是 Host 的工作目录，不一定是当前会话的工作区。',
  extraRoots: '额外索引根目录', extraRootsHint: '每行一个绝对目录路径，最多 32 个；工作区本身始终包含在索引范围内。',
  excludes: '排除目录', excludesHint: '每行一个目录名称，最多 64 个；不能使用路径或 glob 模式。',
  ttl: '索引 TTL（秒）', ttlHint: '范围 1–86,400 秒。过期只标记为陈旧，不会自动重建。',
  save: '保存配置', refresh: '刷新状态', rebuild: '重建索引', clear: '清除索引', cancel: '取消构建',
  reading: '读取中…', saving: '保存中…', rebuilding: '构建中…', clearing: '清除中…', cancelling: '取消中…',
  dirty: '有未保存的更改；刷新状态不会覆盖编辑内容。', saved: '配置已保存；请手动重建以更新实际索引的根目录和排除项。',
  rebuildNeeded: '已保存配置与现有索引不同，请重建以应用配置。', readonly: '只读：仅 Host 所有者可以修改索引设置。',
  status: '索引状态', indexed: '已建立索引', notIndexed: '未建立索引', building: '正在构建', stale: '已过期', fresh: '未过期',
  matches: '配置一致', differs: '配置不一致', configuredRoots: '配置的根目录', actualRoots: '实际已索引根目录',
  missingRoots: '缺失根目录', none: '无', fileCount: '文件数量', bytes: '索引大小', builtAt: '构建时间', buildMs: '构建耗时',
  updatedAt: '状态检查时间', unavailable: '暂无', seconds: '秒', byteUnit: '字节',
  sharedIndex: '标准工具与 UE 工具共享此索引。', standardNotApplied: '标准工具索引接入未生效：', ueIndex: 'UE 工具使用此索引。',
  discardConfirm: '放弃未保存的索引配置并切换工作区？', clearConfirm: '清除所选工作区的索引？不会删除项目文件或已保存配置。',
  'error.workspace': '请输入无控制字符的工作区绝对路径（最多 4,096 个字符）。',
  'error.roots': '额外根目录必须为无控制字符的绝对路径（最多 32 个路径，每个最多 4,096 个字符）。',
  'error.excludes': '排除目录只能填写名称，不能填写路径或模式（最多 64 个名称，每个最多 128 个字符）。',
  'error.ttl': 'TTL 必须为 1–86,400 秒，最多精确到毫秒。',
  'error.remote': '索引请求失败。', 'error.response': 'Host 返回了无效的索引视图。',
  symbols: '源码符号索引', symbolsEnable: '启用源码索引', symbolsProvider: '项目类型',
  symbolsProviderNone: '请选择项目类型…',
  symbolsHint: '在路径索引之外，按项目类型解析源码中的类、继承和声明。关闭时不会解析文件；首次建库仍需手动，后续可选择自动更新。',
  symbolsAutoUpdate: '后台自动增量更新',
  symbolsAutoUpdateHint: '默认关闭。首次手动建库后，每 30 秒检查源码路径、大小和修改时间，变化后等待 2 秒合并更新；查询仍可使用上一份快照。源码索引关闭时不监测。',
  symbolsAutoUnavailable: '当前 Host 尚未支持自动更新。更新插件后请完全退出并重开 Desktop；加载新 Host 前此开关不可用。',
  'error.symbolsAutoUpdate': '自动更新设置必须是布尔开关值。',
  symbolsAutoStatus: '自动更新', symbolsAutoLastCheck: '最近后台检查', symbolsAutoNext: '预计更新时间',
  symbolsAutoError: '后台检查／更新错误：',
  symbolsAutoPaused: '本批变化已暂停。新的不同变化、重新启用自动更新或手动建库可恢复。',
  'symbolsAutoState.off': '已关闭', 'symbolsAutoState.waiting-first-build': '等待首次手动建库',
  'symbolsAutoState.idle': '监测中', 'symbolsAutoState.checking': '正在检查源码变化',
  'symbolsAutoState.scheduled': '更新已排队', 'symbolsAutoState.updating': '后台更新中',
  'symbolsAutoState.paused': '已暂停', 'symbolsAutoPause.cancelled': '已取消', 'symbolsAutoPause.failed': '失败后暂停',
  symbolsDetected: '检测到该工作区是：', symbolsUse: '使用',
  symbolsDirs: '源码目录', symbolsDirsHint: '每行一个相对工作区的目录，最多 32 个；留空使用该项目类型的默认目录：',
  symbolsCallMacros: '额外的调用型宏', symbolsCallMacrosHint: '每行一个宏名，形如 NAME(...)，解析前会被遮蔽（项目私有宏）。',
  symbolsIdentMacros: '额外的标识符型宏', symbolsIdentMacrosHint: '每行一个宏名，形如修饰用的单个标识符，解析前会被遮蔽。',
  'error.symbolsProvider': '启用源码索引前请先选择项目类型。',
  'error.symbolsDirs': '源码目录必须是相对工作区的路径，不能包含 .. 、绝对路径或通配符（最多 32 个）。',
  'error.symbolsMacros': '宏名必须是 C 标识符（最多 64 个，每个最多 64 个字符）。',
  symbolsBuild: '建立源码索引', symbolsBuilding: '解析中…', symbolsCancel: '取消解析／更新', symbolsClear: '清除源码索引',
  symbolsClearConfirm: '清除所选工作区的源码符号索引？不会删除项目文件或已保存配置。',
  symbolsAutoSave: '源码设置自动保存；文本输入停顿片刻或离开输入框后保存，无需点击保存按钮。',
  symbolsSaving: '正在保存源码设置…', symbolsSaved: '源码设置已保存。', symbolsPending: '源码设置尚未保存成功。',
  'symbolsProvider.unreal': 'UE 项目', 'symbolsProvider.cpp': '通用 C++ 项目',
  symbolsElapsed: '已用时', symbolsDuration: '上次建库耗时', symbolsParsed: '本次解析', symbolsUnchanged: '未变化', symbolsRemoved: '已移除',
  'symbolsPhase.start': '正在启动', 'symbolsPhase.discover': '正在发现源码文件', 'symbolsPhase.parse': '正在解析源码文件', 'symbolsPhase.commit': '正在提交快照',
  'symbolsState.disabled': '未启用', 'symbolsState.not-ready': '已启用，尚未建立', 'symbolsState.building': '首次解析中',
  'symbolsState.ready': '就绪', 'symbolsState.stale': '已过期（文件或设置有变化）', 'symbolsState.updating': '正在更新（仍使用上一份快照）',
  symbolsFiles: '已解析文件', symbolsSymbols: '符号数量', symbolsSkipped: '跳过', symbolsErrors: '含语法错误的文件', symbolsSize: '数据库大小',
  symbolsMissing: '缺失目录', symbolsBuiltAt: '构建时间', symbolsProgress: '进度', symbolsConfigChanged: '设置与快照不一致，请重新建立。',
  symbolsLastError: '最近一次失败：', symbolsManual: '首次建库始终需要手动触发；不开启自动更新时，后续也需手动建立。首次解析大型项目可能需要一分钟以上。'
};

Object.assign(en, {
  'session.description': 'Path searches, source symbol queries and explicit access metadata for this conversation only.',
  'session.since': 'Collected since', 'session.window': 'Retained statistics window',
  'session.history': 'Only calls observed after collection was enabled are counted. Earlier conversation activity is not backfilled.',
  'session.timing': 'Durations sum only timed tool calls, from pre-execute through result (including authorization, scheduling and post-processing), not model thinking time or measured savings. Concurrent calls may exceed wall-clock time.',
  'session.evidence': 'Index use comes from execution evidence, including zero-result index queries. grep always searches content live; unknown sources do not prove index use.',
  'session.loading': 'Loading conversation statistics…', 'session.empty': 'No collected path accesses or searches in this statistics window.',
  'session.noMatches': 'No requests match the current filters.', 'session.noDirectories': 'No explicit directory scopes were collected.',
  'session.error': 'Could not read this conversation’s search statistics.', 'session.invalid': 'The host returned invalid conversation statistics.',
  'session.unavailable': 'The running host has not loaded the search-statistics endpoint (HTTP 404).',
  'session.restartHint': 'After a plugin update, finish active tasks, fully quit DeepSeek Harness (including the tray), and reopen it. Refreshing the page alone does not reload the host. If this persists after restarting, check plugin activation. Automatic retries are paused; Refresh statistics retries manually.',
  'session.noId': 'No conversation selected.', 'session.truncated': 'Statistics are bounded. Some older records or rows are not displayed; totals describe the retained window, not complete conversation history.',
  'session.partial': 'This result is filtered. Summary totals describe the retained conversation window; directory and request rows follow the filters.',
  'session.summary': 'Summary', 'session.directories': 'Directory access ranking', 'session.queries': 'Request details',
  'session.calls': 'Recorded calls', 'session.searches': 'Searches', 'session.duration': 'Cumulative search time',
  'session.indexRate': 'Index use / successful known-source path searches', 'session.index': 'Path index', 'session.scan': 'Live path scan',
  'session.grep': 'Live grep', 'session.live': 'Live execution', 'session.unknown': 'Unknown source', 'session.access': 'Live path access',
  'session.toolDuration': 'Cumulative tool time', 'session.timed': 'Timed / recorded calls',
  'session.outside': 'Outside index roots', 'session.excluded': 'Excluded inside roots', 'session.inside': 'Within index scope',
  'session.scopeUnknown': 'Unknown scope', 'session.failures': 'Failed', 'session.cancelled': 'Cancelled', 'session.success': 'Succeeded',
  'session.results': 'Results', 'session.withResults': 'Index queries with results', 'session.zero': 'Zero-result searches',
  'session.filters': 'Filter requests', 'session.source': 'Execution source', 'session.pathFilter': 'Index scope', 'session.textFilter': 'Path, tool, symbol or action',
  'session.all': 'All', 'session.external': 'Outside or excluded', 'session.reset': 'Reset filters',
  'session.directory': 'Directory / search scope', 'session.visits': 'Calls', 'session.time': 'Time',
  'session.tool': 'Tool', 'session.pattern': 'Query', 'session.path': 'Explicit path / scope', 'session.outcome': 'Outcome',
  'session.reason': 'Fallback / reason', 'session.elapsed': 'Duration', 'session.updated': 'Last refreshed',
  'session.displayed': 'Matching / loaded requests', 'session.refresh': 'Refresh statistics',
  'session.persistence': 'Statistics persistence failed; the in-memory view may not survive a restart.',
  'session.retained': 'Retained records', 'session.dropped': 'Dropped records', 'session.rowLimits': 'Request / directory row limits',
  'session.filterHint': 'Filters apply only to the latest loaded requests (up to 200). Filtered directories are aggregated from those requests, not from the full statistics window.',
  'session.durationUnknown': 'Timing unavailable', 'session.filterLimit': 'Text filter is limited to 256 characters.',
  'session.reason.forced-scan': 'Scan explicitly requested', 'session.reason.file-scope': 'File scope requires scanning',
  'session.reason.outside-roots': 'Scope outside index roots', 'session.reason.excluded-directory': 'Directory excluded from index',
  'session.reason.unsupported-pattern': 'Pattern unsupported by index', 'session.reason.content-search': 'Live content search'
});
Object.assign(zh, {
  'session.description': '仅展示当前会话的路径搜索、源码符号查询与显式访问元数据。',
  'session.since': '开始采集时间', 'session.window': '保留的统计窗口',
  'session.history': '只统计启用采集后实际观察到的调用；不回填此前会话活动。',
  'session.timing': '耗时仅累加有计时的工具调用，从预执行事件到结果（含授权、调度及后处理），不是模型思考时间，也不是实测节省时间；并发累计耗时可能超过墙钟时间。',
  'session.evidence': '索引使用以执行证据为准：索引查询 0 结果仍计为使用索引。grep 始终实时搜索内容；未知来源不能证明使用索引。',
  'session.loading': '正在加载会话统计…', 'session.empty': '此统计窗口尚无采集到的路径访问或搜索。',
  'session.noMatches': '没有符合当前筛选的请求。', 'session.noDirectories': '尚未采集到显式目录或搜索范围。',
  'session.error': '无法读取当前会话的搜索统计。', 'session.invalid': 'Host 返回了无效的会话统计。',
  'session.unavailable': '运行中的 Host 尚未加载搜索统计接口（HTTP 404）。',
  'session.restartHint': '如果刚更新插件，请先结束正在执行的任务，完整退出 DeepSeek Harness（包括托盘），再重新打开；只刷新页面不会重新加载后端。重启后仍报错时，请检查插件是否成功启用。已暂停自动重试，可点击“刷新统计”手动重试。',
  'session.noId': '未选择会话。', 'session.truncated': '统计有容量上限：部分较早记录或行未展示；汇总仅代表保留窗口，不是完整会话历史。',
  'session.partial': '当前结果已筛选；汇总显示保留窗口的会话总计，目录及明细按筛选展示。',
  'session.summary': '汇总', 'session.directories': '访问目录排行', 'session.queries': '请求明细',
  'session.calls': '已记录调用', 'session.searches': '搜索次数', 'session.duration': '累计搜索耗时',
  'session.indexRate': '索引使用 / 来源已知且成功的路径搜索', 'session.index': '路径索引', 'session.scan': '实时路径扫描',
  'session.grep': '实时 grep', 'session.live': '实时执行', 'session.unknown': '来源未知', 'session.access': '实时路径访问',
  'session.toolDuration': '累计工具耗时', 'session.timed': '有耗时 / 已记录调用',
  'session.outside': '索引根范围外', 'session.excluded': '根内被排除', 'session.inside': '索引范围内',
  'session.scopeUnknown': '范围未知', 'session.failures': '失败', 'session.cancelled': '取消', 'session.success': '成功',
  'session.results': '结果数', 'session.withResults': '有结果的索引查询', 'session.zero': '零结果搜索',
  'session.filters': '筛选请求', 'session.source': '执行来源', 'session.pathFilter': '索引范围', 'session.textFilter': '路径、工具、符号或操作',
  'session.all': '全部', 'session.external': '索引外或被排除', 'session.reset': '重置筛选',
  'session.directory': '目录 / 搜索范围', 'session.visits': '调用次数', 'session.time': '时间',
  'session.tool': '工具', 'session.pattern': '查询', 'session.path': '显式路径 / 范围', 'session.outcome': '结果状态',
  'session.reason': '回退 / 原因', 'session.elapsed': '耗时', 'session.updated': '最近刷新',
  'session.displayed': '符合筛选 / 已加载请求', 'session.refresh': '刷新统计',
  'session.persistence': '统计持久化失败；当前内存中的统计可能无法在重启后保留。',
  'session.retained': '保留记录', 'session.dropped': '已丢弃记录', 'session.rowLimits': '请求 / 目录展示上限',
  'session.filterHint': '筛选只作用于最新加载的请求（最多 200 条）；筛选后的目录排行从这些请求聚合，不代表全部统计窗口。',
  'session.durationUnknown': '耗时未知', 'session.filterLimit': '文本筛选最多 256 个字符。',
  'session.reason.forced-scan': '显式要求实时扫描', 'session.reason.file-scope': '文件范围使用实时扫描',
  'session.reason.outside-roots': '范围在索引根目录外', 'session.reason.excluded-directory': '目录被索引排除',
  'session.reason.unsupported-pattern': '索引不支持该查询模式', 'session.reason.content-search': '实时内容搜索'
});

Object.assign(en, {
  'session.distribution': 'Execution-source distribution', 'session.sourceTime': 'Tool time by source',
  'session.directoryChart': 'Most visited directories', 'session.chartScope': 'Charts · matching loaded requests only',
  'session.chartHint': 'Charts include recorded successes, failures and cancellations; source evidence is not the successful-search index-use rate above.',
  'session.chartEmpty': 'No matching collected requests to chart.', 'session.legend': 'Source legend',
  'session.callUnit': 'calls', 'session.timedShort': 'timed', 'session.topHint': 'Top 6 by explicit calls. A multi-scope call can contribute to several directories; bars are relative to the most visited directory.',
  'session.timingHint': 'Only timed calls contribute to bars; missing timings are not measured zero. Cumulative tool time may overlap.',
  'session.quality': 'Results & coverage', 'session.collection': 'Collection details', 'session.detailsHint': 'Full paths, query patterns and fallback reasons remain available below.',
  'session.knownPaths': 'successful known-source path searches', 'session.searchSubset': 'of recorded calls', 'session.legendCount': 'Share of loaded calls',
  'session.statusLegend': 'Coverage & outcome', 'session.liveOther': 'Other live access', 'session.summaryScope': 'Retained conversation window'
});
Object.assign(zh, {
  'session.distribution': '执行来源分布', 'session.sourceTime': '各来源工具耗时',
  'session.directoryChart': '高频访问目录', 'session.chartScope': '图表 · 仅当前筛选后的已加载请求',
  'session.chartHint': '图表包含已记录的成功、失败及取消调用；来源证据不等同于上方成功路径搜索的索引使用率。',
  'session.chartEmpty': '暂无符合筛选的已采集请求可绘图。', 'session.legend': '来源图例',
  'session.callUnit': '次', 'session.timedShort': '有计时', 'session.topHint': '按显式调用次数显示前 6 个目录；多范围调用可计入多个目录。横条相对最高调用次数，不代表互斥占比。',
  'session.timingHint': '横条仅累加有计时的调用，未知耗时不当作已测 0。并发工具累计耗时可能重叠。',
  'session.quality': '结果与范围', 'session.collection': '采集详情', 'session.detailsHint': '完整路径、查询与回退原因保留在下方明细。',
  'session.knownPaths': '来源已知且成功的路径搜索', 'session.searchSubset': '占已记录调用', 'session.legendCount': '占已加载调用',
  'session.statusLegend': '范围与结果', 'session.liveOther': '其他实时访问', 'session.summaryScope': '保留窗口的会话汇总'
});

function isAbsolutePath(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 4096 && !/[\x00-\x1f\x7f]/.test(value)
    && (/^[A-Za-z]:[\\/]/.test(value) || /^(?:\\\\|\/\/)[^\\/]+[\\/][^\\/]+/.test(value) || /^\/(?!\/)/.test(value));
}
function lines(value) { return [...new Set(String(value || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean))]; }
Object.assign(en, {
  'session.symbols': 'Source symbol index', 'session.symbolSummary': 'Source index queries',
  'session.symbolQueries': 'Symbol query calls', 'session.symbolUsed': 'Successful snapshot queries',
  'session.symbolTime': 'Cumulative symbol query time', 'session.symbolManagement': 'Index management calls',
  'session.symbolTimeHint': 'Observed tool-lifecycle time, not model thinking time; concurrent calls can overlap.',
  'session.symbolResults': 'Queries with results', 'session.symbolZero': 'Zero-result snapshot queries',
  'session.symbolFailures': 'Failed symbol queries', 'session.symbolCancelled': 'Cancelled symbol queries',
  'session.symbolSince': 'Source statistics collected since', 'session.symbolLegacy': 'This host has not enabled source-index statistics. Restart after installing the update; missing statistics are not measured zero.',
  'session.symbolHint': 'Counts symbol_query snapshot queries separately from symbol_index status/build/cancel/clear. Only execution evidence proves snapshot use; zero-result queries also count. Source queries do not change the path-index use rate. Earlier calls are not backfilled.',
  'session.symbolScopeHint': 'Source query directories describe the committed snapshot scope, not files read by this call. “Within index scope” uses the relevant index, not just the path index.',
  'session.symbolQuery': 'Query / symbol / action / filters', 'session.symbolSnapshot': 'Snapshot',
  'session.action.find': 'Find symbols', 'session.action.bases': 'Base classes', 'session.action.derived': 'Derived classes',
  'session.action.interfaces': 'Interface implementers', 'session.action.methods': 'Members', 'session.action.overrides': 'Override candidates',
  'session.action.status': 'Index status', 'session.action.build': 'Build index', 'session.action.cancel': 'Cancel build', 'session.action.clear': 'Clear index',
  'session.reason.symbol-index/disabled': 'Source index disabled', 'session.reason.symbol-index/not-ready': 'Source index not built'
});
Object.assign(zh, {
  'session.symbols': '源码符号索引', 'session.symbolSummary': '源码索引查询',
  'session.symbolQueries': '符号查询调用', 'session.symbolUsed': '成功使用快照',
  'session.symbolTime': '累计符号查询耗时', 'session.symbolManagement': '索引管理调用',
  'session.symbolTimeHint': '工具生命周期耗时，不含模型思考；并发调用的累计时间可能重叠。',
  'session.symbolResults': '有结果的查询', 'session.symbolZero': '快照零结果查询',
  'session.symbolFailures': '符号查询失败', 'session.symbolCancelled': '符号查询取消',
  'session.symbolSince': '源码统计采集开始', 'session.symbolLegacy': '当前 Host 尚未启用源码索引统计。安装更新后重启才能采集；缺失统计不等于已测为零。',
  'session.symbolHint': '单独统计 symbol_query 快照查询与 symbol_index 状态／建库／取消／清除。使用快照以实际执行证据为准，零结果也计入；不影响路径索引使用率，不补记升级前调用。',
  'session.symbolScopeHint': '源码查询目录表示已提交快照的覆盖范围，并非本次逐个读取的文件。“索引范围内”以对应索引为准，不仅是路径索引。',
  'session.symbolQuery': '查询／符号／操作／筛选条件', 'session.symbolSnapshot': '快照',
  'session.action.find': '查找符号', 'session.action.bases': '基类', 'session.action.derived': '派生类',
  'session.action.interfaces': '接口实现', 'session.action.methods': '成员', 'session.action.overrides': '重写候选',
  'session.action.status': '索引状态', 'session.action.build': '建立索引', 'session.action.cancel': '取消建库', 'session.action.clear': '清除索引',
  'session.reason.symbol-index/disabled': '源码索引未启用', 'session.reason.symbol-index/not-ready': '源码索引尚未建立'
});
Object.assign(en, {
  'session.indexSummary': 'Path-index search efficiency', 'session.indexMatchTime': 'Average path match',
  'session.indexWaitTime': 'Average snapshot wait', 'session.indexHitRate': 'Index queries with results',
  'session.indexSlowest': 'Slowest path match', 'session.indexTimed': 'Queries with split timing', 'session.indexRebuilt': 'Queries that waited for a rebuild',
  'session.indexMatchHint': 'In-memory match only, per timed index query.', 'session.indexWaitHint': 'Reading, refreshing or queuing a shared snapshot build.',
  'session.indexSlowestHint': 'Largest single path match in the retained window, not a percentile.',
  'session.indexHint': 'Timing covers successful path-index glob executions only. Snapshot wait is separated from the path match, so a slow reply caused by an index rebuild is not reported as slow matching. These are observed tool timings, not model time or savings; failed, cancelled, scan, grep, symbol and unknown-source calls are excluded.',
  'session.indexLegacy': 'This Host does not report separate path-index timing yet. Fully restart Desktop after updating the plugin; earlier calls are not backfilled.',
  'session.indexMatchShort': 'match', 'session.indexWaitShort': 'snapshot wait', 'session.indexRebuiltShort': 'waited for rebuild'
});
Object.assign(zh, {
  'session.indexSummary': '路径索引搜索效率', 'session.indexMatchTime': '平均路径匹配',
  'session.indexWaitTime': '平均快照等待', 'session.indexHitRate': '有结果的索引查询',
  'session.indexSlowest': '最慢单次匹配', 'session.indexTimed': '有分段计时的查询', 'session.indexRebuilt': '等待重建的查询',
  'session.indexMatchHint': '仅内存中的路径匹配，按有计时的索引查询平均。', 'session.indexWaitHint': '读取、刷新或排队等待共享快照构建。',
  'session.indexSlowestHint': '保留窗口内最大的单次路径匹配，不是分位数。',
  'session.indexHint': '计时仅覆盖成功的路径索引 glob 执行。快照等待与实际路径匹配分开统计，因此重建索引导致的慢响应不会被当成匹配慢。这些是观测到的工具耗时，不是模型耗时或节省时间；扫描、grep、符号查询、失败、取消及来源未知均不计入。',
  'session.indexLegacy': '当前 Host 尚未提供路径索引分段计时。更新插件后完整重启 Desktop；更早的调用不会被补记。',
  'session.indexMatchShort': '匹配', 'session.indexWaitShort': '快照等待', 'session.indexRebuiltShort': '等待过重建'
});
const SYMBOL_FIELDS = ['symbolsEnabled', 'symbolsAutoUpdate', 'symbolsProvider', 'symbolsDirs', 'symbolsCallMacros', 'symbolsIdentMacros'];
const MACRO_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
Object.assign(en, {
  'session.outsideRanking': 'Outside-index directory search ranking',
  'session.outsideHint': 'Successful glob scans caused by scopes outside the index roots, grouped by workspace across the retained session window. Reads, content searches, forced scans, failures and excluded-directory fallbacks are not counted. This ranking is independent of the request filters below.',
  'session.outsideConfigHint': 'Adds the exact directory to this workspace’s local machine settings only; it does not grant file access, change exclusions or build an index. Directory size is not estimated: large directories can make the next build expensive.',
  'session.outsideMissing': 'This Host does not expose outside-directory recommendations yet. Fully restart Desktop after updating the plugin; older records with proven scan evidence can then be ranked.',
  'session.outsideEmpty': 'No qualifying outside-root directory scans in the retained window.',
  'session.outsideLimit': 'Showing at most 50 directories, selected by call count. Counts cover retained records only; dropped or expired records are not included.',
  'session.outsideSort': 'Sort within this ranking', 'session.outsideSortCalls': 'Search calls', 'session.outsideSortTime': 'Cumulative tool time',
  'session.outsideWorkspace': 'Configuration workspace', 'session.outsideLast': 'Last search', 'session.outsideAction': 'Current configuration / action',
  'session.outsideTimed': 'Timed calls', 'session.outsideAdd': 'Add to index', 'session.outsideAdding': 'Adding…',
  'session.outsideStatus.covered': 'Already covered by current roots', 'session.outsideStatus.excluded': 'Blocked by directory exclusions',
  'session.outsideStatus.root-limit': 'Additional-root limit reached', 'session.outsideStatus.broad-root': 'Filesystem root — not recommended',
  'session.outsideAdded': 'Directory added to local workspace settings. The next indexed query or a manual rebuild applies the new configuration; history is unchanged.',
  'session.outsideAlready': 'This directory is already covered; no configuration was changed.',
  'session.outsideBuild': 'A build is already running; it may still use the earlier configuration.',
  'session.outsideAddError': 'Could not add the directory. Refresh the ranking to check the latest configuration before retrying.',
  'session.outsideConflict': 'Configuration changed in another window. Refresh the ranking, then retry; no settings were overwritten.',
  'session.outsideForbidden': 'Only the deployment owner can add index roots.',
  'session.outsideAddUnavailable': 'The add-root endpoint is not loaded. Fully restart Desktop after updating the plugin.'
});
Object.assign(zh, {
  'session.outsideRanking': '索引外目录搜索排行',
  'session.outsideHint': '按工作区汇总当前会话保留窗口内，因目录在索引根范围外而回退扫描的成功 glob 调用。不计普通读写、内容搜索、强制扫描、失败或排除目录回退；不受下方请求筛选影响。',
  'session.outsideConfigHint': '仅将实际目录追加到对应工作区的本机配置，不扩大访问权限、不改排除项、不自动重建。未估算目录大小；大型目录可能增加下次构建成本。',
  'session.outsideMissing': '当前 Host 尚未提供索引外目录推荐。更新插件后完整重启 Desktop；已有明确扫描证据的保留记录届时可纳入排行。',
  'session.outsideEmpty': '保留窗口内暂无符合条件的索引外目录扫描。',
  'session.outsideLimit': '最多展示按搜索次数选出的 50 个目录。次数仅覆盖保留记录，不包含已丢弃或过期记录。',
  'session.outsideSort': '排行内排序', 'session.outsideSortCalls': '搜索次数', 'session.outsideSortTime': '累计工具耗时',
  'session.outsideWorkspace': '配置工作区', 'session.outsideLast': '最近搜索', 'session.outsideAction': '当前配置 / 操作',
  'session.outsideTimed': '有计时的调用', 'session.outsideAdd': '加入索引', 'session.outsideAdding': '正在加入…',
  'session.outsideStatus.covered': '当前配置已覆盖', 'session.outsideStatus.excluded': '被目录排除规则阻止',
  'session.outsideStatus.root-limit': '额外根目录数量已达上限', 'session.outsideStatus.broad-root': '磁盘根目录，不建议添加',
  'session.outsideAdded': '已追加到对应工作区的本机配置。下一次索引查询或手动重建时应用；历史统计不变。',
  'session.outsideAlready': '该目录已被覆盖，未修改配置。',
  'session.outsideBuild': '已有构建正在进行，可能仍使用先前配置。',
  'session.outsideAddError': '添加目录失败。请刷新排行检查最新配置，再决定是否重试。',
  'session.outsideConflict': '配置已被其他窗口修改。请刷新排行后重试；没有覆盖已有设置。',
  'session.outsideForbidden': '仅部署所有者可以添加索引根目录。',
  'session.outsideAddUnavailable': '添加目录接口尚未加载。更新插件后请完整重启 Desktop。'
});

function draftOf(view) {
  const symbols = view.policy.symbols || {};
  return { extraRoots: view.policy.extraRoots.join('\n'), excludes: view.policy.excludes.join('\n'), ttlSeconds: String(view.policy.ttlMs / 1000),
    symbolsEnabled: symbols.enabled === true, symbolsAutoUpdate: symbols.autoUpdate === true, symbolsProvider: typeof symbols.provider === 'string' ? symbols.provider : '',
    symbolsDirs: (symbols.sourceDirs || []).join('\n'), symbolsCallMacros: (symbols.callMacros || []).join('\n'), symbolsIdentMacros: (symbols.identMacros || []).join('\n') };
}
function validSourceDir(dir) {
  const text = dir.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  return text.length > 0 && text.length <= 260 && !/[\x00-\x1f\x7f*?{}\[\]!]/.test(text) && !/^[A-Za-z]:/.test(text) && !text.startsWith('/')
    && text.split('/').every(part => part !== '' && part !== '.' && part !== '..');
}
function validateDraft(draft) {
  const extraRoots = lines(draft.extraRoots);
  const excludes = lines(draft.excludes);
  if (extraRoots.length > 32 || extraRoots.some(root => !isAbsolutePath(root))) return { error: 'error.roots' };
  if (excludes.length > 64 || excludes.some(name => name.length > 128 || /[\\/*?{}\[\]!\x00-\x1f\x7f]/.test(name) || name === '.' || name === '..')) return { error: 'error.excludes' };
  const seconds = Number(draft.ttlSeconds);
  const ttlMs = Math.round(seconds * 1000);
  if (!/^\d+(?:\.\d{1,3})?$/.test(draft.ttlSeconds.trim()) || !Number.isFinite(seconds) || ttlMs < 1000 || ttlMs > 86400000) return { error: 'error.ttl' };
  const sourceDirs = lines(draft.symbolsDirs), callMacros = lines(draft.symbolsCallMacros), identMacros = lines(draft.symbolsIdentMacros);
  if (draft.symbolsEnabled && !draft.symbolsProvider) return { error: 'error.symbolsProvider' };
  if (sourceDirs.length > 32 || !sourceDirs.every(validSourceDir)) return { error: 'error.symbolsDirs' };
  if (callMacros.length > 64 || identMacros.length > 64 || ![...callMacros, ...identMacros].every(name => MACRO_NAME.test(name))) return { error: 'error.symbolsMacros' };
  // Untouched/off symbol settings are omitted so the saved document stays identical to older versions.
  if (draft.symbolsAutoUpdate !== undefined && typeof draft.symbolsAutoUpdate !== 'boolean') return { error: 'error.symbolsAutoUpdate' };
  const touched = draft.symbolsEnabled === true || draft.symbolsAutoUpdate === true || draft.symbolsProvider || sourceDirs.length || callMacros.length || identMacros.length;
  const symbols = { enabled: draft.symbolsEnabled === true, provider: draft.symbolsProvider || '', sourceDirs, callMacros, identMacros,
    ...(draft.symbolsAutoUpdate === true ? {autoUpdate: true} : {}) };
  return { policy: touched ? { extraRoots, excludes, ttlMs, symbols } : { extraRoots, excludes, ttlMs } };
}
function errorMessage(error) {
  if (typeof error === 'string') return error;
  if (error && typeof error.message === 'string') return error.message;
  if (error && typeof error.code === 'string') return error.code;
  return '';
}
function sessionError(error) {
  const detail = errorMessage(error);
  // Only an HTTP routing failure for this exact endpoint is a load/activation
  // problem. Authorization and other transport failures keep their own detail.
  const unavailable = /\/api\/searchIndexAnalytics\/read(?::|\s)/.test(detail) && /\bHTTP 404\b/.test(detail);
  return { key: unavailable ? 'session.unavailable' : 'session.error', detail };
}
function validView(view) {
  return view && typeof view.workspace === 'string' && Number.isInteger(view.revision) && view.policy
    && Array.isArray(view.policy.extraRoots) && Array.isArray(view.policy.excludes) && Number.isFinite(view.policy.ttlMs)
    && ['roots', 'indexedRoots', 'missingRoots', 'knownWorkspaces'].every(key => Array.isArray(view[key]));
}

/** A single-file external store; stale requests cannot change a new workspace or a retired page. */
class SearchIndexController {
  constructor(remote, options = {}) {
    this.remote = remote;
    this.confirm = options.confirm || (message => typeof window !== 'undefined' && window.confirm(message));
    this.t = options.t || (key => en[key] || key);
    // Browser Web-IDL timers require Window as their receiver. Never save a
    // native timer on the controller then invoke it as this.setTimer(...).
    // Node timers accept that call shape, which previously hid the UI crash.
    this.setTimer = options.setInterval || ((callback, ms) => globalThis.setInterval(callback, ms));
    this.clearTimer = options.clearInterval || (handle => globalThis.clearInterval(handle));
    this.pollMs = options.pollMs === undefined ? 1000 : options.pollMs;
    this.setSaveTimer = options.setTimeout || ((callback, ms) => globalThis.setTimeout(callback, ms));
    this.clearSaveTimer = options.clearTimeout || (handle => globalThis.clearTimeout(handle));
    this.autoSaveMs = options.autoSaveMs === undefined ? 500 : options.autoSaveMs;
    this.saveTimer = null;
    this.symbolSaving = null;
    this.polling = null;
    this.retiring = false;
    this.now = options.now || Date.now;
    this.listeners = new Set();
    this.requests = new Set();
    this.epoch = 0;
    this.serial = 0;
    this.disposed = false;
    this.timer = null;
    this.state = { workspace: '', pathInput: '', knownWorkspaces: [], view: null, draft: null, baseDraft: null,
      expectedRevision: null, dirty: false, busy: null, symbolSaving: false, error: null, notice: null, updatedAt: null };
    this.subscribe = listener => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
    this.getSnapshot = () => this.state;
  }
  update(patch) {
    if (this.disposed) return;
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
  activate() {
    if (this.disposed || this.retiring) return () => {};
    if (this.timer !== null) this.clearTimer(this.timer);
    if (this.symbolSaving) this.symbolSaving.then(() => { if (!this.disposed && !this.retiring && this.timer !== null) this.refresh(); });
    else this.refresh();
    if (this.pollMs > 0) this.timer = this.setTimer(() => this.poll(), this.pollMs);
    return () => this.deactivate();
  }
  deactivate() {
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
    this.invalidate();
    this.update({ busy: null });
    // A valid last edit must reach the host even if the settings tab closes
    // before its debounce expires. Saves are not abortable host mutations.
    return this.saveSymbols();
  }
  invalidate() {
    this.epoch += 1;
    this.serial += 1;
    for (const request of this.requests) request.abort();
    this.requests.clear();
  }
  dispose() {
    const saving = this.deactivate();
    this.retiring = true;
    this.listeners.clear();
    if (this.symbolSaving) return saving.finally(() => { this.disposed = true; });
    this.disposed = true;
    return saving;
  }
  symbolsDirty() { return Boolean(this.state.draft && SYMBOL_FIELDS.some(key => this.state.draft[key] !== this.state.baseDraft[key])); }
  edit(field, value) {
    if (this.disposed || this.retiring || !this.state.draft || this.state.busy || this.state.view.writable !== true || ![ 'extraRoots', 'excludes', 'ttlSeconds', ...SYMBOL_FIELDS].includes(field)) return;
    const draft = { ...this.state.draft, [field]: value };
    const dirty = Object.keys(draft).some(key => draft[key] !== this.state.baseDraft[key]);
    this.update({ draft, dirty, error: null, notice: null });
    if (SYMBOL_FIELDS.includes(field)) {
      if (field === 'symbolsEnabled' || field === 'symbolsProvider' || field === 'symbolsAutoUpdate') return this.saveSymbols();
      this.scheduleSymbols();
    }
  }
  clearSymbolsTimer() {
    if (this.saveTimer !== null) this.clearSaveTimer(this.saveTimer);
    this.saveTimer = null;
  }
  scheduleSymbols() {
    this.clearSymbolsTimer();
    if (!this.symbolsDirty() || this.disposed || this.retiring) return;
    this.saveTimer = this.setSaveTimer(() => { this.saveTimer = null; this.saveSymbols(); }, this.autoSaveMs);
  }
  /** Auto-save only source settings: never submit an unfinished path-index draft. */
  saveSymbols() {
    this.clearSymbolsTimer();
    if (this.symbolSaving) return this.symbolSaving;
    if (this.disposed || !this.symbolsDirty()) return Promise.resolve(!this.disposed);
    if (this.state.busy || this.state.view.writable !== true) return Promise.resolve(false);
    const initial = validateDraft({ ...this.state.baseDraft, ...Object.fromEntries(SYMBOL_FIELDS.map(key => [key, this.state.draft[key]])) });
    if (initial.error) { this.update({ error: { key: initial.error }, notice: null }); return Promise.resolve(false); }
    const operation = (async () => {
      this.serial += 1; // An older status read cannot overwrite this save's view.
      this.update({ symbolSaving: true, error: null, notice: null });
      while (this.symbolsDirty()) {
        const { workspace, expectedRevision, draft, baseDraft } = this.state;
        const submitted = { ...baseDraft, ...Object.fromEntries(SYMBOL_FIELDS.map(key => [key, draft[key]])) };
        const checked = validateDraft(submitted);
        if (checked.error) { this.update({ error: { key: checked.error } }); return false; }
        try {
          const response = await this.remote.save({ workspace, expectedRevision, policy: checked.policy });
          if (!response || response.ok !== true) {
            this.update({ error: { key: 'error.remote', detail: errorMessage(response && response.error) } });
            return false;
          }
          if (!validView(response.value) || response.value.workspace !== workspace) { this.update({ error: { key: 'error.response' } }); return false; }
          const saved = draftOf(response.value);
          const nextBase = { ...this.state.baseDraft };
          const nextDraft = { ...this.state.draft };
          for (const key of SYMBOL_FIELDS) {
            nextBase[key] = saved[key];
            if (nextDraft[key] === submitted[key]) nextDraft[key] = saved[key];
          }
          this.update({ view: response.value, baseDraft: nextBase, draft: nextDraft,
            dirty: Object.keys(nextDraft).some(key => nextDraft[key] !== nextBase[key]),
            expectedRevision: response.value.revision, updatedAt: this.now(), notice: 'symbolsSaved' });
          // Edits made while awaiting the host are retained and saved next,
          // using the revision returned by our own previous save.
        } catch (error) {
          this.update({ error: { key: 'error.remote', detail: errorMessage(error) } });
          return false;
        }
      }
      return true;
    })();
    const settled = operation.finally(() => {
      this.symbolSaving = null;
      this.update({ symbolSaving: false });
    });
    this.symbolSaving = settled;
    return settled;
  }
  /** Read-only polling is independent of the long-running build RPC. */
  async poll() {
    if (this.disposed || this.retiring || this.polling || this.symbolSaving || !this.state.view || (this.state.busy && !['symbolBuild', 'rebuild'].includes(this.state.busy))) return false;
    const epoch = this.epoch, serial = this.serial, workspace = this.state.workspace;
    const controller = new AbortController();
    this.polling = controller;
    this.requests.add(controller);
    try {
      const response = await this.remote.read({ workspace });
      if (this.disposed || controller.signal.aborted || epoch !== this.epoch || serial !== this.serial) return false;
      if (!response || response.ok !== true || !validView(response.value) || response.value.workspace !== workspace) return false;
      this.accept(response.value, false, 'poll');
      return true;
    } catch { return false; }
    finally {
      this.requests.delete(controller);
      if (this.polling === controller) this.polling = null;
    }
  }
  editWorkspacePath(pathInput) { if (!this.state.busy) this.update({ pathInput, error: null }); }
  async selectWorkspace(value) {
    if (this.disposed || this.retiring || (this.state.busy && this.state.busy !== 'read')) return false;
    const workspace = String(value).trim();
    if (!isAbsolutePath(workspace)) { this.update({ error: { key: 'error.workspace' } }); return false; }
    if (workspace === this.state.workspace) { this.update({ pathInput: workspace }); return true; }
    const epoch = this.epoch;
    if (this.symbolsDirty() || this.symbolSaving) await this.saveSymbols();
    if (this.disposed || this.retiring || epoch !== this.epoch) return false;
    if (this.state.dirty && !await this.confirm(this.t('discardConfirm'))) return false;
    if (this.disposed || this.retiring || epoch !== this.epoch) return false;
    this.clearSymbolsTimer();
    this.invalidate();
    this.update({ workspace, pathInput: workspace, view: null, draft: null, baseDraft: null, expectedRevision: null,
      dirty: false, busy: null, error: null, notice: null, updatedAt: null });
    return this.refresh();
  }
  accept(view, resetDraft, operation) {
    const dirty = this.state.dirty;
    const patch = { view, workspace: view.workspace,
      knownWorkspaces: [...new Set([...view.knownWorkspaces, view.workspace])], updatedAt: this.now() };
    if (!this.state.view || this.state.pathInput === this.state.workspace) patch.pathInput = view.workspace;
    if (resetDraft || !dirty) {
      patch.draft = draftOf(view);
      patch.baseDraft = patch.draft;
      patch.dirty = false;
      patch.expectedRevision = view.revision;
    }
    if (operation === 'save') patch.notice = 'saved';
    if (operation === 'rebuild' || operation === 'clear') patch.notice = null;
    this.update(patch);
  }
  async request(method, request, options = {}) {
    if (this.disposed || this.retiring || this.symbolSaving || (this.state.busy && !((method === 'cancel' && this.state.busy === 'rebuild') || (method === 'symbolCancel' && this.state.busy === 'symbolBuild')))) return false;
    const epoch = this.epoch;
    const serial = ++this.serial;
    const controller = new AbortController();
    this.requests.add(controller);
    this.update({ busy: method, ...(options.background ? {} : { error: null }),
      ...(method === 'rebuild' && this.state.view ? { view: { ...this.state.view, building: true } } : {}) });
    try {
      const response = await (method === 'rebuild' || method === 'symbolBuild'
        ? this.remote[method](request, controller.signal) : this.remote[method](request));
      if (this.disposed || epoch !== this.epoch || serial !== this.serial) return false;
      if (!response || response.ok !== true) {
        this.update({ error: { key: 'error.remote', detail: errorMessage(response && response.error) } });
        return false;
      }
      if (!validView(response.value)) { this.update({ error: { key: 'error.response' } }); return false; }
      this.accept(response.value, method === 'save', method);
      if (method === 'cancel' || method === 'symbolCancel') for (const pending of this.requests) if (pending !== controller) pending.abort();
      return true;
    } catch (error) {
      if (!this.disposed && epoch === this.epoch && serial === this.serial && error.name !== 'AbortError')
        this.update({ error: { key: 'error.remote', detail: errorMessage(error) } });
      return false;
    } finally {
      this.requests.delete(controller);
      if (!this.disposed && epoch === this.epoch && serial === this.serial) {
        this.update({ busy: null });
        if (this.symbolsDirty() && !this.state.error) this.scheduleSymbols();
      }
    }
  }
  refresh(background = false) {
    return this.request('read', this.state.workspace ? { workspace: this.state.workspace } : {}, { background });
  }
  save() {
    const state = this.state;
    if (state.busy || !state.draft || !state.dirty || state.view.writable !== true) return Promise.resolve(false);
    const checked = validateDraft(state.draft);
    if (checked.error) { this.update({ error: { key: checked.error } }); return Promise.resolve(false); }
    return this.request('save', { workspace: state.workspace, expectedRevision: state.expectedRevision, policy: checked.policy });
  }
  rebuild() {
    const state = this.state;
    if (!state.view || state.view.writable !== true || state.dirty || state.busy || state.view.building) return Promise.resolve(false);
    return this.request('rebuild', { workspace: state.workspace });
  }
  async clear() {
    const state = this.state;
    if (!state.view || state.view.writable !== true || state.dirty || state.busy || state.view.building || !state.view.indexed) return false;
    const epoch = this.epoch;
    if (!await this.confirm(this.t('clearConfirm')) || this.disposed || epoch !== this.epoch || this.state.workspace !== state.workspace || this.state.busy || this.state.dirty) return false;
    return this.request('clear', { workspace: state.workspace });
  }
  cancel() {
    const state = this.state;
    if (!state.view || state.view.writable !== true || (state.busy && state.busy !== 'rebuild') || (!state.view.building && state.busy !== 'rebuild')) return Promise.resolve(false);
    return this.request('cancel', { workspace: state.workspace });
  }
  /** Manual source-symbol build. Saving can schedule opt-in updates, never a first build. */
  async symbolBuild() {
    const epoch = this.epoch;
    if (!await this.saveSymbols() || this.disposed || this.retiring || epoch !== this.epoch) return false;
    const state = this.state, status = state.view && state.view.symbolStatus;
    if (!status || state.view.writable !== true || this.symbolsDirty() || state.busy || status.building || !(state.view.policy.symbols && state.view.policy.symbols.enabled === true)) return false;
    return this.request('symbolBuild', { workspace: state.workspace });
  }
  symbolCancel() {
    const state = this.state, status = state.view && state.view.symbolStatus;
    const autoPending = status && status.autoUpdate && ['scheduled', 'checking', 'updating'].includes(status.autoUpdate.state);
    if (!status || state.view.writable !== true || (state.busy && state.busy !== 'symbolBuild') || (!status.building && !autoPending && state.busy !== 'symbolBuild')) return Promise.resolve(false);
    return this.request('symbolCancel', { workspace: state.workspace });
  }
  async symbolClear() {
    const state = this.state, status = state.view && state.view.symbolStatus;
    if (!status || state.view.writable !== true || this.symbolsDirty() || this.symbolSaving || state.busy || status.building || !status.snapshot) return false;
    const epoch = this.epoch;
    if (!await this.confirm(this.t('symbolsClearConfirm')) || this.disposed || epoch !== this.epoch || this.state.workspace !== state.workspace || this.state.busy || this.symbolSaving || this.symbolsDirty()) return false;
    return this.request('symbolClear', { workspace: state.workspace });
  }
}

function formatBytes(bytes, t) {
  if (!Number.isFinite(bytes)) return t('unavailable');
  if (bytes < 1024) return `${bytes} ${t('byteUnit')}`;
  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  let value = bytes / 1024, unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return `${value.toFixed(1)} ${units[unit]}`;
}
function timestamp(value, t) {
  if (value === null || value === undefined) return t('unavailable');
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? t('unavailable') : date.toLocaleString();
}
function RootList({ title, values, t, missing }) {
  return h('div', { className: 'dsh-search-index-roots' }, h('h3', null, title),
    values.length ? h('ul', null, values.map(value => h('li', { key: value, className: missing ? 'dsh-search-index-missing' : undefined }, value))) : h('p', { className: 'dsh-search-index-muted' }, t('none')));
}
function IndexPage({ t, controller }) {
  const state = React.useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const id = React.useId();
  React.useEffect(() => controller.activate(), [controller]);
  const view = state.view;
  const busy = Boolean(state.busy);
  const writable = view && view.writable === true;
  const editDisabled = busy || !writable;
  const actionBusy = busy || state.symbolSaving;
  const symDirty = controller.symbolsDirty();
  const pathDirty = Boolean(state.draft && ['extraRoots', 'excludes', 'ttlSeconds'].some(key => state.draft[key] !== state.baseDraft[key]));
  const providerLabel = item => t(`symbolsProvider.${item.id}`) === `symbolsProvider.${item.id}` ? item.label : t(`symbolsProvider.${item.id}`);
  const buildActive = Boolean(view && view.building) || state.busy === 'rebuild';
  const draft = state.draft || { extraRoots: '', excludes: '', ttlSeconds: '', symbolsEnabled: false, symbolsAutoUpdate: false, symbolsProvider: '', symbolsDirs: '', symbolsCallMacros: '', symbolsIdentMacros: '' };
  const providers = (view && Array.isArray(view.symbolProviders)) ? view.symbolProviders : [];
  const provider = providers.find(item => item.id === draft.symbolsProvider);
  const suggested = view && providers.find(item => item.id === view.suggestedProvider);
  const symbolError = key => (state.error && state.error.key === key ? true : undefined);
  const symStatus = view && view.symbolStatus;
  const symBuilding = Boolean(symStatus && symStatus.building) || state.busy === 'symbolBuild';
  const symSnapshot = symStatus && symStatus.snapshot;
  const symAuto = symStatus && symStatus.autoUpdate;
  const symAutoPending = symAuto && ['scheduled', 'checking', 'updating'].includes(symAuto.state);
  const symState = state.symbolSaving ? 'symbolsSaving' : symDirty ? 'symbolsPending'
    : `symbolsState.${symBuilding ? (symSnapshot ? 'updating' : 'building') : symStatus && symStatus.state}`;
  const symProgress = symStatus && symStatus.progress;
  const elapsedMs = symProgress && Number.isFinite(symProgress.elapsedMs) ? symProgress.elapsedMs
    : symStatus && Number.isFinite(symStatus.startedAt) ? Math.max(0, controller.now() - symStatus.startedAt) : null;
  const duration = ms => Number.isFinite(ms) ? `${(Math.max(0, ms) / 1000).toFixed(1)} ${t('seconds')}` : t('unavailable');
  const count = value => Number.isFinite(value) ? value.toLocaleString() : t('unavailable');
  const symbolControls = symStatus && h('div', { className: 'dsh-search-index-symbols-status', 'aria-busy': symBuilding || state.symbolSaving },
    h('p', { role: 'status', className: 'dsh-search-index-status-labels' }, h('span', null, t(symState) === symState ? symStatus.state : t(symState))),
    symBuilding && h('div', { className: 'dsh-search-index-progress' },
      h('progress', { ...(symProgress && symProgress.total > 0 ? { max: symProgress.total, value: symProgress.done } : {}), 'aria-label': t('symbolsProgress') }),
      h('span', { className: 'dsh-search-index-muted' }, symProgress && symProgress.total > 0 ? ` ${count(symProgress.done)} / ${count(symProgress.total)}` : t('symbolsPhase.discover'))),
    symBuilding && h('dl', { className: 'dsh-search-index-metadata' }, [
      ['symbolsElapsed', duration(elapsedMs)], ['symbolsParsed', count(symProgress && symProgress.parsed)], ['symbolsSymbols', count(symProgress && symProgress.symbols)]
    ].map(([key, value]) => h('div', { key }, h('dt', null, t(key)), h('dd', null, value)))),
    symBuilding && symProgress && h('p', { className: 'dsh-search-index-muted' }, t(`symbolsPhase.${symProgress.phase}`)),
    symSnapshot && h('dl', { className: 'dsh-search-index-metadata' }, [
      ['symbolsFiles', symSnapshot.files.toLocaleString()], ['symbolsSymbols', symSnapshot.symbols.toLocaleString()],
      ['symbolsSkipped', symSnapshot.skippedFiles.toLocaleString()], ['symbolsErrors', symSnapshot.filesWithParseErrors.toLocaleString()],
      ['symbolsSize', formatBytes(symStatus.sizeBytes, t)], ['symbolsBuiltAt', timestamp(symSnapshot.builtAt, t)],
      ['symbolsDuration', duration(symSnapshot.lastPass && symSnapshot.lastPass.ms)],
      ['symbolsParsed', count(symSnapshot.lastPass && symSnapshot.lastPass.parsed)],
      ['symbolsUnchanged', count(symSnapshot.lastPass && symSnapshot.lastPass.unchanged)], ['symbolsRemoved', count(symSnapshot.lastPass && symSnapshot.lastPass.removed)]
    ].map(([key, value]) => h('div', { key }, h('dt', null, t(key)), h('dd', null, value)))),
    symSnapshot && symSnapshot.missingDirs.length > 0 && h('p', { className: 'dsh-search-index-notice' }, `${t('symbolsMissing')}: ${symSnapshot.missingDirs.join(', ')}`),
    symSnapshot && symSnapshot.configChanged && h('p', { className: 'dsh-search-index-notice' }, t('symbolsConfigChanged')),
    symStatus.lastError && h('p', { className: 'dsh-search-index-notice', role: 'alert' }, `${t('symbolsLastError')} ${symStatus.lastError}`),
    symAuto && h('div', { className: 'dsh-search-index-symbols-auto-status' },
      h('p', { role: 'status' }, h('strong', null, `${t('symbolsAutoStatus')}: `), t(`symbolsAutoState.${symAuto.state}`),
        symAuto.state === 'paused' && symAuto.pauseReason ? ` (${t(`symbolsAutoPause.${symAuto.pauseReason}`)})` : ''),
      symAuto.state === 'paused' && h('p', { className: 'dsh-search-index-muted' }, t('symbolsAutoPaused')),
      (symAuto.lastCheckedAt != null || symAuto.nextUpdateAt != null) && h('dl', { className: 'dsh-search-index-metadata' },
        [[ 'symbolsAutoLastCheck', symAuto.lastCheckedAt ], [ 'symbolsAutoNext', symAuto.nextUpdateAt ]]
          .filter(([, value]) => value != null).map(([key, value]) => h('div', { key }, h('dt', null, t(key)), h('dd', null, timestamp(value, t))))),
      symAuto.lastError && symAuto.lastError !== symStatus.lastError && h('p', { className: 'dsh-search-index-notice', role: 'alert' }, `${t('symbolsAutoError')} ${symAuto.lastError}`)),
    h('p', { className: 'dsh-search-index-muted' }, t('symbolsAutoSave')),
    h('p', { className: 'dsh-search-index-muted' }, t('symbolsManual')),
    h('div', { className: 'dsh-search-index-actions' },
      h('button', { type: 'button', disabled: !writable || busy || symBuilding || !(draft.symbolsEnabled && draft.symbolsProvider), onClick: () => controller.symbolBuild() }, t(state.busy === 'symbolBuild' || symBuilding ? 'symbolsBuilding' : 'symbolsBuild')),
      h('button', { type: 'button', disabled: !writable || !(symBuilding || symAutoPending) || (busy && state.busy !== 'symbolBuild'), onClick: () => controller.symbolCancel() }, t('symbolsCancel')),
      h('button', { type: 'button', className: 'dsh-search-index-danger', disabled: !writable || actionBusy || symDirty || symBuilding || !symSnapshot, onClick: () => controller.symbolClear() }, t('symbolsClear'))));
  const labelInput = (name, label, hint, input) => h('div', { className: 'dsh-search-index-field' },
    h('label', { htmlFor: `${id}-${name}` }, t(label)), input, h('p', { id: `${id}-${name}-hint`, className: 'dsh-search-index-muted' },
      t(hint), name === 'sym-dirs' && provider ? ` ${provider.defaultSourceDirs.join(', ')}` : ''));
  const buttons = [
    h('button', { key: 'save', type: 'button', disabled: editDisabled || state.symbolSaving || !pathDirty, onClick: () => controller.save() }, t(state.busy === 'save' ? 'saving' : 'save')),
    h('button', { key: 'refresh', type: 'button', disabled: actionBusy, onClick: () => controller.refresh() }, t(state.busy === 'read' ? 'reading' : 'refresh')),
    h('button', { key: 'rebuild', type: 'button', disabled: !writable || actionBusy || state.dirty || buildActive, onClick: () => controller.rebuild() }, t(state.busy === 'rebuild' ? 'rebuilding' : 'rebuild')),
    h('button', { key: 'clear', type: 'button', className: 'dsh-search-index-danger', disabled: !writable || actionBusy || state.dirty || buildActive || !view.indexed, onClick: () => controller.clear() }, t(state.busy === 'clear' ? 'clearing' : 'clear')),
    h('button', { key: 'cancel', type: 'button', disabled: !writable || !buildActive || (busy && state.busy !== 'rebuild'), onClick: () => controller.cancel() }, t(state.busy === 'cancel' ? 'cancelling' : 'cancel'))
  ];
  const statuses = view ? [t(view.indexed ? 'indexed' : 'notIndexed'), ...(buildActive ? [t('building')] : []),
    ...(view.indexed ? [t(view.stale ? 'stale' : 'fresh'), t(view.configurationMatches ? 'matches' : 'differs')] : [])] : [];
  const meta = view && view.meta;
  const integration = view && view.integration;
  return h('section', { className: 'dsh-search-index', 'aria-labelledby': `${id}-title` },
    h('h2', { id: `${id}-title` }, t('title')),
    h('p', { className: 'dsh-search-index-muted' }, t('description')),
    h('div', { className: 'dsh-search-index-field' }, h('label', { htmlFor: `${id}-known` }, t('knownWorkspaces')),
      h('select', { id: `${id}-known`, value: state.workspace, disabled: actionBusy || !state.knownWorkspaces.length, onChange: event => controller.selectWorkspace(event.target.value), 'aria-describedby': `${id}-workspace-hint` },
        !state.workspace && h('option', { value: '' }, t('workspace')), state.knownWorkspaces.map(workspace => h('option', { key: workspace, value: workspace }, workspace))),
      h('p', { id: `${id}-workspace-hint`, className: 'dsh-search-index-muted' }, t('hostWorkspace'))),
    h('form', { className: 'dsh-search-index-workspace', onSubmit: event => { event.preventDefault(); controller.selectWorkspace(state.pathInput); } },
      h('label', { htmlFor: `${id}-path` }, t('workspacePath')),
      h('div', { className: 'dsh-search-index-inline' }, h('input', { id: `${id}-path`, type: 'text', value: state.pathInput, disabled: busy, spellCheck: false, autoComplete: 'off', onChange: event => controller.editWorkspacePath(event.target.value), 'aria-invalid': state.error && state.error.key === 'error.workspace' ? true : undefined }),
        h('button', { type: 'submit', disabled: actionBusy || !state.pathInput.trim() }, t('openWorkspace')))),
    view && h('p', { className: 'dsh-search-index-selected' }, h('strong', null, `${t('workspace')}: `), view.workspace),
    view && !writable && h('p', { role: 'status', className: 'dsh-search-index-notice' }, t('readonly')),
    state.error && h('p', { role: 'alert', className: 'dsh-search-index-error' }, t(state.error.key), state.error.detail ? ` ${state.error.detail}` : ''),
    pathDirty && h('p', { role: 'status', className: 'dsh-search-index-notice' }, t('dirty')),
    state.notice && h('p', { role: 'status', className: 'dsh-search-index-notice' }, t(state.notice)),
    view && view.indexed && !view.configurationMatches && h('p', { className: 'dsh-search-index-notice' }, t('rebuildNeeded')),
    h('fieldset', { disabled: editDisabled, className: 'dsh-search-index-policy', 'aria-busy': busy },
      h('legend', { className: 'dsh-search-index-sr-only' }, t('save')),
      labelInput('extra', 'extraRoots', 'extraRootsHint', h('textarea', { id: `${id}-extra`, rows: 4, value: draft.extraRoots, spellCheck: false, 'aria-describedby': `${id}-extra-hint`, 'aria-invalid': state.error && state.error.key === 'error.roots' ? true : undefined, onChange: event => controller.edit('extraRoots', event.target.value) })),
      labelInput('excludes', 'excludes', 'excludesHint', h('textarea', { id: `${id}-excludes`, rows: 4, value: draft.excludes, spellCheck: false, 'aria-describedby': `${id}-excludes-hint`, 'aria-invalid': state.error && state.error.key === 'error.excludes' ? true : undefined, onChange: event => controller.edit('excludes', event.target.value) })),
      labelInput('ttl', 'ttl', 'ttlHint', h('input', { id: `${id}-ttl`, type: 'number', min: 1, max: 86400, step: 0.001, inputMode: 'decimal', value: draft.ttlSeconds, 'aria-describedby': `${id}-ttl-hint`, 'aria-invalid': state.error && state.error.key === 'error.ttl' ? true : undefined, onChange: event => controller.edit('ttlSeconds', event.target.value) }))),
      h('div', { className: 'dsh-search-index-symbols' },
        h('h3', null, t('symbols')),
        h('p', { className: 'dsh-search-index-muted' }, t('symbolsHint')),
        h('fieldset', { className: 'dsh-search-index-symbols-inputs', disabled: editDisabled },
        h('div', { className: 'dsh-search-index-field' },
          h('label', { className: 'dsh-search-index-check', htmlFor: `${id}-sym-enabled` },
            h('input', { id: `${id}-sym-enabled`, type: 'checkbox', checked: draft.symbolsEnabled === true, onChange: event => controller.edit('symbolsEnabled', event.target.checked) }),
            h('span', null, t('symbolsEnable')))),
        h('div', { className: 'dsh-search-index-field' },
          h('label', { className: 'dsh-search-index-check', htmlFor: `${id}-sym-auto-update` },
            h('input', { id: `${id}-sym-auto-update`, type: 'checkbox', checked: draft.symbolsAutoUpdate === true,
              disabled: !draft.symbolsEnabled || !symAuto, 'aria-describedby': `${id}-sym-auto-update-hint`,
              onChange: event => controller.edit('symbolsAutoUpdate', event.target.checked) }),
            h('span', null, t('symbolsAutoUpdate'))),
          h('p', { id: `${id}-sym-auto-update-hint`, className: 'dsh-search-index-muted' }, t('symbolsAutoUpdateHint')),
          symStatus && !symAuto && h('p', { className: 'dsh-search-index-notice' }, t('symbolsAutoUnavailable'))),
        h('div', { className: 'dsh-search-index-field' },
          h('label', { htmlFor: `${id}-sym-provider` }, t('symbolsProvider')),
          h('select', { id: `${id}-sym-provider`, value: draft.symbolsProvider, 'aria-invalid': symbolError('error.symbolsProvider'), onChange: event => controller.edit('symbolsProvider', event.target.value) },
            h('option', { value: '' }, t('symbolsProviderNone')),
            providers.map(item => h('option', { key: item.id, value: item.id }, providerLabel(item)))),
          suggested && draft.symbolsProvider !== suggested.id && h('p', { className: 'dsh-search-index-muted' }, `${t('symbolsDetected')} ${providerLabel(suggested)} `,
            h('button', { type: 'button', onClick: () => controller.edit('symbolsProvider', suggested.id) }, t('symbolsUse')))),
        provider && h('div', { className: 'dsh-search-index-symbols-detail' },
          labelInput('sym-dirs', 'symbolsDirs', 'symbolsDirsHint', h('textarea', { id: `${id}-sym-dirs`, rows: 3, value: draft.symbolsDirs, placeholder: provider.defaultSourceDirs.join('\n'), spellCheck: false, 'aria-describedby': `${id}-sym-dirs-hint`, 'aria-invalid': symbolError('error.symbolsDirs'), onChange: event => controller.edit('symbolsDirs', event.target.value), onBlur: () => controller.saveSymbols() })),
          provider.language === 'cpp' && labelInput('sym-call', 'symbolsCallMacros', 'symbolsCallMacrosHint', h('textarea', { id: `${id}-sym-call`, rows: 2, value: draft.symbolsCallMacros, spellCheck: false, 'aria-describedby': `${id}-sym-call-hint`, 'aria-invalid': symbolError('error.symbolsMacros'), onChange: event => controller.edit('symbolsCallMacros', event.target.value), onBlur: () => controller.saveSymbols() })),
          provider.language === 'cpp' && labelInput('sym-ident', 'symbolsIdentMacros', 'symbolsIdentMacrosHint', h('textarea', { id: `${id}-sym-ident`, rows: 2, value: draft.symbolsIdentMacros, spellCheck: false, 'aria-describedby': `${id}-sym-ident-hint`, 'aria-invalid': symbolError('error.symbolsMacros'), onChange: event => controller.edit('symbolsIdentMacros', event.target.value), onBlur: () => controller.saveSymbols() })))),
        symbolControls),
    h('div', { className: 'dsh-search-index-actions', 'aria-busy': busy }, buttons),
    h('div', { className: 'dsh-search-index-status', 'aria-labelledby': `${id}-status`, 'aria-busy': busy }, h('h3', { id: `${id}-status` }, t('status')),
      h('p', { role: 'status', className: 'dsh-search-index-status-labels' }, statuses.length ? statuses.map(label => h('span', { key: label }, label)) : t(state.busy === 'read' ? 'reading' : 'unavailable')),
      integration && h('p', { className: 'dsh-search-index-muted' }, integration.standard && integration.standard.applied ? t('sharedIndex')
        : `${integration.ue ? t('ueIndex') + ' ' : ''}${t('standardNotApplied')} ${errorMessage(integration.standard && integration.standard.reason) || t('unavailable')}`),
      h('dl', { className: 'dsh-search-index-metadata' }, [
        ['fileCount', meta && Number.isFinite(meta.fileCount) ? meta.fileCount.toLocaleString() : t('unavailable')],
        ['bytes', formatBytes(meta && meta.bytes, t)], ['builtAt', timestamp(meta && meta.builtAt, t)],
        ['buildMs', meta && Number.isFinite(meta.buildMs) ? `${(meta.buildMs / 1000).toFixed(3)} ${t('seconds')}` : t('unavailable')],
        ['updatedAt', timestamp(state.updatedAt, t)]
      ].map(([key, value]) => h('div', { key }, h('dt', null, t(key)), h('dd', null, value)))),
      view && h('div', { className: 'dsh-search-index-root-grid' }, h(RootList, { title: t('configuredRoots'), values: view.roots, t }),
        h(RootList, { title: t('actualRoots'), values: view.indexedRoots, t }), h(RootList, { title: t('missingRoots'), values: view.missingRoots, t, missing: true }))));
}

const SESSION_RECORD_LIMIT = 200;
const SESSION_DIRECTORY_LIMIT = 50;
const SESSION_TEXT_LIMIT = 256;
const SOURCES = ['index', 'symbols', 'scan', 'live', 'unknown'];
const SYMBOL_QUERY_ACTIONS = ['find', 'bases', 'derived', 'interfaces', 'methods', 'overrides'];
const SYMBOL_INDEX_ACTIONS = ['status', 'build', 'cancel', 'clear'];
const SYMBOL_STATES = ['disabled', 'not-ready', 'building', 'ready', 'stale', 'updating'];
const SYMBOL_SUMMARY_COUNTS = ['symbolQueryCalls', 'symbolIndexCalls', 'symbolsCalls', 'symbolsResultCalls', 'symbolsZeroResultCalls', 'symbolFailedCalls', 'symbolCancelledCalls', 'symbolTimedCalls'];
function hasSymbolSummary(view) { return view && SYMBOL_SUMMARY_COUNTS.every(key => count(view.summary[key])) && duration(view.summary.symbolDurationMs); }
// Path-index timing arrives as one optional group; a host without it must not
// be read as "measured zero", and a partial group is rejected outright.
const INDEX_TIMING_COUNTS = ['indexTimedCalls', 'indexWaitMs', 'indexMatchMs', 'indexRebuiltCalls', 'indexMatchMaxMs'];
function hasIndexTiming(view) {
  if (!view || !view.summary) return false;
  return INDEX_TIMING_COUNTS.every(key => count(view.summary[key])) && view.summary.indexTimedCalls <= view.summary.indexCalls;
}
const COVERAGE = ['indexed-root', 'outside-roots', 'excluded-directory', 'unknown'];
const summaryCounts = ['accessCalls', 'searchCalls', 'globCalls', 'grepCalls', 'indexCalls', 'scanCalls', 'liveCalls', 'unknownCalls',
  'indexResultCalls', 'zeroResultCalls', 'failedCalls', 'cancelledCalls', 'outsideRootCalls', 'excludedDirectoryCalls', 'timedCalls'];
const boundedString = (value, max = 4096) => typeof value === 'string' && value.length <= max;
const count = value => Number.isSafeInteger(value) && value >= 0;
const duration = value => Number.isFinite(value) && value >= 0;
const nullableTime = value => value === null || (duration(value) && value <= 8640000000000000);
function outsideAddError(error) {
  const detail = errorMessage(error);
  const code = error?.code || '';
  const key = code === 'index-settings/conflict' ? 'session.outsideConflict'
    : code === 'gateway/forbidden' ? 'session.outsideForbidden'
      : /\/api\/searchIndexSettings\/addRoot(?::|\s)/.test(detail) && /\bHTTP 404\b/.test(detail) ? 'session.outsideAddUnavailable' : 'session.outsideAddError';
  return { key, detail };
}
const OUTSIDE_STATUSES = ['available', 'covered', 'excluded', 'root-limit', 'broad-root'];
function validOutsideDirectories(view) {
  if (view.outsideDirectories === undefined && view.outsideDirectoriesTruncated === undefined) return true;
  if (!Array.isArray(view.outsideDirectories) || view.outsideDirectories.length > SESSION_DIRECTORY_LIMIT || typeof view.outsideDirectoriesTruncated !== 'boolean') return false;
  const seen = new Set();
  return view.outsideDirectories.every(row => {
    if (!row || !boundedString(row.workspace) || !isAbsolutePath(row.workspace) || !boundedString(row.path) || !isAbsolutePath(row.path)
      || !count(row.calls) || row.calls === 0 || !count(row.timedCalls) || row.timedCalls > row.calls
      || !(row.timedCalls === 0 ? row.durationMs === null : duration(row.durationMs)) || !nullableTime(row.lastAt)
      || !count(row.revision) || !OUTSIDE_STATUSES.includes(row.status)) return false;
    const key = `${directoryKey(row.workspace)}\u0000${directoryKey(row.path)}`;
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
}
function validSessionView(view, sessionId) {
  if (!view || view.version !== 1 || view.sessionId !== sessionId || !nullableTime(view.collectionStartedAt)
    || !nullableTime(view.windowStartedAt) || !nullableTime(view.updatedAt) || !count(view.retainedRecords) || !count(view.droppedRecords)
    || typeof view.truncated !== 'boolean' || !(view.persistenceError === null || boundedString(view.persistenceError))
    || !count(view.limit) || view.limit < 1 || view.limit > SESSION_RECORD_LIMIT || !view.summary
    || !Array.isArray(view.records) || view.records.length > SESSION_RECORD_LIMIT || !Array.isArray(view.directories) || view.directories.length > 10000) return false;
  if (!validOutsideDirectories(view)) return false;
  const summary = view.summary;
  if (!summaryCounts.every(key => count(summary[key])) || !duration(summary.toolDurationMs) || !duration(summary.searchDurationMs)
    || !(summary.indexRate === null || (duration(summary.indexRate) && summary.indexRate <= 1))) return false;
  if (view.symbolsCollectionStartedAt !== undefined && (view.symbolsCollectionStartedAt === null || !duration(view.symbolsCollectionStartedAt))) return false;
  if ((SYMBOL_SUMMARY_COUNTS.some(key => summary[key] !== undefined) || summary.symbolDurationMs !== undefined) && !hasSymbolSummary(view)) return false;
  if (INDEX_TIMING_COUNTS.some(key => summary[key] !== undefined) && !hasIndexTiming(view)) return false;
  const paths = values => Array.isArray(values) && values.length <= 256 && values.every(value => boundedString(value));
  return view.records.every(record => record && boundedString(record.id, 512) && record.id.length > 0 && record.sessionId === sessionId
    && boundedString(record.callId, 512) && boundedString(record.rootCallId, 512) && boundedString(record.tool, 256)
    && nullableTime(record.at) && boundedString(record.workspace) && paths(record.scopePaths) && paths(record.directories)
    && SOURCES.includes(record.source) && (record.reason === null || boundedString(record.reason))
    && (record.total === null || count(record.total)) && ['success', 'error', 'cancelled'].includes(record.status)
    && (record.durationMs === null || duration(record.durationMs))
    && ((record.indexWaitMs === undefined && record.indexMatchMs === undefined && record.indexRebuilt === undefined)
      || (record.tool === 'glob' && record.source === 'index' && record.status === 'success'
        && count(record.indexWaitMs) && count(record.indexMatchMs) && typeof record.indexRebuilt === 'boolean'))
    && ['pattern', 'include'].every(key => record[key] === undefined || boundedString(record[key]))
    && ['symbol', 'namespace', 'tag', 'method'].every(key => record[key] === undefined || boundedString(record[key], 256))
    && (record.kind === undefined || boundedString(record.kind, 64))
    && (record.action === undefined || (record.tool === 'symbol_query' ? SYMBOL_QUERY_ACTIONS : record.tool === 'symbol_index' ? SYMBOL_INDEX_ACTIONS : []).includes(record.action))
    && (record.symbolState === undefined || SYMBOL_STATES.includes(record.symbolState))
    && (record.symbolProvider === undefined || boundedString(record.symbolProvider, 40))
    && (record.snapshotBuiltAt === undefined || boundedString(record.snapshotBuiltAt, 64))
    && (record.source !== 'symbols' || record.tool === 'symbol_query')
    && Array.isArray(record.coverage) && record.coverage.length <= 256
    && record.coverage.every(item => item && boundedString(item.path) && COVERAGE.includes(item.kind)))
    && view.directories.every(item => item && boundedString(item.path) && ['calls', 'searchCalls', 'outsideRootCalls', 'excludedDirectoryCalls'].every(key => count(item[key]))
      && duration(item.durationMs) && nullableTime(item.lastAt));
}

/** Session statistics with explicit owner configuration actions. Visibility owns read polling. */
class SessionSearchController {
  constructor(remote, options = {}) {
    this.remote = remote;
    this.settingsRemote = options.settingsRemote;
    this.addOperation = null;
    this.setTimer = options.setInterval || ((callback, ms) => globalThis.setInterval(callback, ms));
    this.clearTimer = options.clearInterval || (handle => globalThis.clearInterval(handle));
    this.pollMs = options.pollMs === undefined ? 5000 : options.pollMs;
    this.now = options.now || Date.now;
    this.listeners = new Set();
    this.epoch = 0;
    this.serial = 0;
    this.timer = null;
    this.request = null;
    this.active = false;
    this.disposed = false;
    this.state = { sessionId: options.sessionId || '', view: null, busy: false, error: null, updatedAt: null,
      outsideSort: 'calls', adding: null, addError: null, addNotice: null,
      filters: { source: 'all', coverage: 'all', text: '' } };
    this.subscribe = listener => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
    this.getSnapshot = () => this.state;
  }
  update(patch) {
    if (this.disposed) return;
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
  invalidate() {
    this.epoch += 1;
    this.serial += 1;
    if (this.request) this.request.abort();
    this.request = null;
  }
  setSession(sessionId) {
    if (this.disposed || sessionId === this.state.sessionId) return;
    this.invalidate();
    this.update({ sessionId: boundedString(sessionId, 256) ? sessionId : '', view: null, busy: false, error: null, updatedAt: null,
      outsideSort: 'calls', adding: null, addError: null, addNotice: null,
      filters: { source: 'all', coverage: 'all', text: '' } });
    if (this.active) this.refresh();
  }
  activate() {
    if (this.disposed) return () => {};
    if (this.active) return () => this.deactivate();
    this.active = true;
    this.refresh();
    if (this.pollMs > 0) this.timer = this.setTimer(() => { if (!this.state.busy && !this.addOperation && this.state.error?.key !== 'session.unavailable') this.refresh(true); }, this.pollMs);
    return () => this.deactivate();
  }
  deactivate() {
    this.active = false;
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
    this.invalidate();
    this.update({ busy: false });
  }
  dispose() { this.deactivate(); this.disposed = true; this.listeners.clear(); }
  filter(field, value) {
    if (!['source', 'coverage', 'text'].includes(field)) return;
    if (field === 'source' && !['all', ...SOURCES].includes(value)) return;
    if (field === 'coverage' && !['all', 'external', ...COVERAGE].includes(value)) return;
    if (field === 'text') value = String(value).slice(0, SESSION_TEXT_LIMIT);
    this.update({ filters: { ...this.state.filters, [field]: value } });
  }
  resetFilters() { this.update({ filters: { source: 'all', coverage: 'all', text: '' } }); }
  sortOutside(value) { if (['calls', 'durationMs'].includes(value)) this.update({ outsideSort: value }); }
  async addRoot(row) {
    if (this.disposed || !this.active || this.state.busy || this.addOperation || !this.settingsRemote?.addRoot || row?.status !== 'available') return false;
    const current = this.state.view?.outsideDirectories?.find(item => item.workspace === row.workspace && item.path === row.path);
    if (current !== row) return false; // Never submit a stale rendered revision.
    const operation = { sessionId: this.state.sessionId, row }, epoch = this.epoch;
    this.addOperation = operation;
    this.update({ adding: row, addError: null, addNotice: null });
    let success = false;
    try {
      // Configuration writes are not cancelled on tab hide: aborting a response cannot undo a committed save.
      const response = await this.settingsRemote.addRoot({ workspace: row.workspace, path: row.path, expectedRevision: row.revision });
      if (this.disposed || epoch !== this.epoch || operation.sessionId !== this.state.sessionId) return false;
      if (!response || response.ok !== true) { this.update({ addError: outsideAddError(response?.error) }); return false; }
      const value = response.value;
      if (!value || value.workspace !== row.workspace || value.path !== row.path || typeof value.added !== 'boolean' || !count(value.revision) || typeof value.building !== 'boolean') {
        this.update({ addError: { key: 'session.outsideAddError' } }); return false;
      }
      const outsideDirectories = this.state.view.outsideDirectories.map(item => item.workspace === row.workspace
        ? { ...item, revision: value.revision, ...(directoryKey(item.path) === directoryKey(row.path) ? { status: 'covered' } : {}) } : item);
      this.update({ view: { ...this.state.view, outsideDirectories }, addNotice: { ...value } });
      success = true;
    } catch (error) {
      if (!this.disposed && epoch === this.epoch && operation.sessionId === this.state.sessionId) this.update({ addError: outsideAddError(error) });
    } finally {
      if (this.addOperation === operation) this.addOperation = null;
      if (!this.disposed && this.state.adding === row) this.update({ adding: null });
      if (!this.disposed && this.active) await this.refresh(true);
    }
    return success;
  }
  async refresh(background = false) {
    const sessionId = this.state.sessionId;
    if (this.disposed || !this.active || this.state.busy || this.addOperation || !boundedString(sessionId, 256) || !sessionId) return false;
    const epoch = this.epoch, serial = ++this.serial;
    const request = new AbortController();
    this.request = request;
    this.update({ busy: true, ...(background ? {} : { error: null }) });
    try {
      const response = await this.remote.read({ sessionId, limit: SESSION_RECORD_LIMIT }, request.signal);
      if (this.disposed || !this.active || epoch !== this.epoch || serial !== this.serial) return false;
      if (!response || response.ok !== true) {
        this.update({ error: sessionError(response && response.error) }); return false;
      }
      if (!validSessionView(response.value, sessionId)) { this.update({ error: { key: 'session.invalid' } }); return false; }
      this.update({ view: response.value, error: null, updatedAt: this.now() });
      return true;
    } catch (error) {
      if (!this.disposed && this.active && epoch === this.epoch && serial === this.serial && (!error || error.name !== 'AbortError'))
        this.update({ error: sessionError(error) });
      return false;
    } finally {
      if (this.request === request) this.request = null;
      if (!this.disposed && epoch === this.epoch && serial === this.serial) this.update({ busy: false });
    }
  }
}

// The official conversation shell renders only its selected conversation.view.
// Page visibility additionally prevents hidden browser tabs from polling.
function bindSessionVisibility(controller, page = typeof document === 'undefined' ? null : document) {
  const sync = () => { if (!page || page.visibilityState !== 'hidden') controller.activate(); else controller.deactivate(); };
  sync();
  if (page) page.addEventListener('visibilitychange', sync);
  return () => { if (page) page.removeEventListener('visibilitychange', sync); controller.deactivate(); };
}
function hasSessionFilters(filters) { return filters.source !== 'all' || filters.coverage !== 'all' || filters.text.trim() !== ''; }
function selectSessionRows(view, filters) {
  if (!view) return { records: [], directories: [], filtered: false, directoryTruncated: false };
  const filtered = hasSessionFilters(filters);
  const needle = filters.text.trim().toLocaleLowerCase();
  const records = view.records.filter(record => {
    if (filters.source !== 'all' && record.source !== filters.source) return false;
    if (filters.coverage !== 'all' && !record.coverage.some(item => filters.coverage === 'external'
      ? ['outside-roots', 'excluded-directory'].includes(item.kind) : item.kind === filters.coverage)) return false;
    return !needle || [record.tool, record.pattern || '', record.include || '', record.reason || '', record.action || '', record.symbol || '', record.kind || '', record.namespace || '', record.tag || '', record.method || '', record.symbolState || '', record.symbolProvider || '', ...record.scopePaths, ...record.directories]
      .some(value => value.toLocaleLowerCase().includes(needle));
  });
  let directories = view.directories;
  if (filtered) {
    const grouped = new Map();
    for (const record of records) for (const path of new Set(record.directories)) {
      const directoryId = directoryKey(path);
      let row = grouped.get(directoryId);
      if (!row) { row = { path, calls: 0, searchCalls: 0, outsideRootCalls: 0, excludedDirectoryCalls: 0, durationMs: 0, lastAt: null }; grouped.set(directoryId, row); }
      row.calls += 1;
      if (['glob', 'grep', 'log_evidence', 'symbol_query'].includes(record.tool)) row.searchCalls += 1;
      // Coverage is captured at invocation time. Do not reclassify history from current settings.
      if (record.coverage.some(item => scopeMatchesDirectory(item.path, path, record.tool, record.reason) && item.kind === 'outside-roots')) row.outsideRootCalls += 1;
      if (record.coverage.some(item => scopeMatchesDirectory(item.path, path, record.tool, record.reason) && item.kind === 'excluded-directory')) row.excludedDirectoryCalls += 1;
      if (record.durationMs !== null) row.durationMs += record.durationMs;
      if (record.at !== null) row.lastAt = Math.max(row.lastAt || 0, record.at);
    }
    directories = [...grouped.values()];
  }
  directories = [...directories].sort((a, b) => b.calls - a.calls || b.durationMs - a.durationMs || a.path.localeCompare(b.path));
  return { records, directories: directories.slice(0, SESSION_DIRECTORY_LIMIT), filtered, directoryTruncated: directories.length > SESSION_DIRECTORY_LIMIT };
}
function formatDuration(value, t) {
  if (value === null || value === undefined || !duration(value)) return t('session.durationUnknown');
  return value < 1000 ? `${value.toLocaleString(undefined, { maximumFractionDigits: 2 })} ms` : `${(value / 1000).toLocaleString(undefined, { maximumFractionDigits: 3 })} ${t('seconds')}`;
}
function sourceLabel(source, t, tool) {
  if (source !== 'live') return t(`session.${source}`);
  return t(tool === 'grep' ? 'session.grep' : ['read', 'edit', 'write'].includes(tool) ? 'session.access' : 'session.live');
}
function reasonLabel(reason, t) {
  if (!reason) return t('none');
  return ['forced-scan', 'file-scope', 'outside-roots', 'excluded-directory', 'unsupported-pattern', 'content-search', 'symbol-index/disabled', 'symbol-index/not-ready'].includes(reason)
    ? t(`session.reason.${reason}`) : reason;
}
function directoryKey(value) {
  const normalized = value.replace(/\\/g, '/').replace(/\/+$/, '');
  return /^(?:[A-Za-z]:|\/\/)/.test(normalized) ? normalized.toLowerCase() : normalized;
}
function scopeMatchesDirectory(path, directory, tool, reason) {
  if (directoryKey(path) === directoryKey(directory)) return true;
  if (!['read', 'edit', 'write', 'log_evidence', 'grep'].includes(tool) && !(tool === 'glob' && reason === 'file-scope')) return false;
  const normalized = path.replace(/\\/g, '/');
  return directoryKey(normalized.slice(0, normalized.lastIndexOf('/') + 1)) === directoryKey(directory);
}
function scopeLabel(kind, t) { return t(`session.${({ 'indexed-root': 'inside', 'outside-roots': 'outside', 'excluded-directory': 'excluded', unknown: 'scopeUnknown' })[kind]}`); }
// One stable semantic palette for metrics, graphs, legends and detail badges.
const SOURCE_VISUALS = [
  { key: 'index', label: 'session.index', color: '#14b8a6' },
  { key: 'symbols', label: 'session.symbols', color: '#ec4899' },
  { key: 'scan', label: 'session.scan', color: '#f59e0b' },
  { key: 'grep', label: 'session.grep', color: '#3b82f6' },
  { key: 'access', label: 'session.liveOther', color: '#a78bfa' },
  { key: 'unknown', label: 'session.unknown', color: '#94a3b8' }
];
function recordVisual(record) {
  return record.source === 'live' ? (record.tool === 'grep' ? 'grep' : 'access') : record.source;
}
/** Exact partition of the supplied loaded records, not the retained-window summary.
 * Multi-scope directories are counts, never a mutually exclusive percentage. */
function buildSessionCharts(records) {
  const sources = SOURCE_VISUALS.map(item => ({ ...item, calls: 0, timedCalls: 0, durationMs: 0 }));
  const grouped = new Map();
  let totalDurationMs = 0, timedCalls = 0;
  for (const record of records) {
    const source = sources.find(item => item.key === recordVisual(record));
    source.calls += 1;
    if (record.durationMs !== null) { source.timedCalls += 1; source.durationMs += record.durationMs; totalDurationMs += record.durationMs; timedCalls += 1; }
    for (const path of new Set(record.directories.map(directoryKey))) {
      let row = grouped.get(path);
      if (!row) { row = { path: record.directories.find(value => directoryKey(value) === path), calls: 0, durationMs: 0, timedCalls: 0 }; grouped.set(path, row); }
      row.calls += 1;
      if (record.durationMs !== null) { row.durationMs += record.durationMs; row.timedCalls += 1; }
    }
  }
  const directories = [...grouped.values()].sort((a, b) => b.calls - a.calls || b.durationMs - a.durationMs || a.path.localeCompare(b.path)).slice(0, 6);
  return { sources, totalCalls: records.length, totalDurationMs, timedCalls, directories };
}
function coloredBadge(label, tone, key) {
  return h('span', { key, className: `dsh-search-index-badge dsh-search-index-tone-${tone}` },
    h('span', { className: 'dsh-search-index-dot', 'aria-hidden': true }), label);
}
function SourceCharts({ data, t, id }) {
  const number = value => value.toLocaleString();
  const percent = value => `${value.toLocaleString(undefined, { maximumFractionDigits: 1 })}%`;
  let offset = 0;
  const segments = data.sources.filter(item => item.calls > 0).map(item => {
    const share = item.calls / data.totalCalls * 100, start = offset; offset += share;
    return h('circle', { key: item.key, cx: 60, cy: 60, r: 46, fill: 'none', stroke: item.color, strokeWidth: 13, pathLength: 100,
      strokeDasharray: `${share} ${100 - share}`, strokeDashoffset: -start, transform: 'rotate(-90 60 60)' });
  });
  const maxTime = Math.max(0, ...data.sources.map(item => item.durationMs));
  const chartDescription = data.sources.map(item => `${t(item.label)}: ${number(item.calls)} ${t('session.callUnit')}`).join('; ');
  return h('div', { className: 'dsh-search-index-chart-grid' },
    h('section', { className: 'dsh-search-index-panel', 'aria-labelledby': `${id}-distribution` },
      h('h3', { id: `${id}-distribution` }, t('session.distribution')),
      data.totalCalls > 0 ? h('div', { className: 'dsh-search-index-distribution' },
        h('div', { className: 'dsh-search-index-donut-wrap' },
          h('svg', { className: 'dsh-search-index-donut', viewBox: '0 0 120 120', role: 'img', 'aria-label': `${t('session.distribution')}. ${chartDescription}` },
            h('circle', { cx: 60, cy: 60, r: 46, fill: 'none', stroke: 'var(--dsw-alias-border-l2, #64748b)', strokeWidth: 13 }), segments),
          h('div', { className: 'dsh-search-index-donut-center', 'aria-hidden': true }, h('strong', null, number(data.totalCalls)), h('span', null, t('session.callUnit')))),
        h('ul', { className: 'dsh-search-index-source-legend', 'aria-label': t('session.legend') }, data.sources.map(item => h('li', { key: item.key },
          coloredBadge(t(item.label), item.key), h('strong', null, number(item.calls)), h('span', { className: 'dsh-search-index-muted' }, percent(item.calls / data.totalCalls * 100))))))
        : h('p', { className: 'dsh-search-index-chart-empty', role: 'status' }, t('session.chartEmpty'))),
    h('section', { className: 'dsh-search-index-panel', 'aria-labelledby': `${id}-source-time` },
      h('div', { className: 'dsh-search-index-panel-heading' }, h('h3', { id: `${id}-source-time` }, t('session.sourceTime')),
        h('strong', null, data.totalCalls > 0 && data.timedCalls === 0 ? t('session.durationUnknown') : formatDuration(data.totalDurationMs, t))),
      data.totalCalls > 0 ? h('div', { className: 'dsh-search-index-time-bars', role: 'img', 'aria-label': `${t('session.sourceTime')}. ${data.sources.map(item => `${t(item.label)}: ${item.calls > 0 && item.timedCalls === 0 ? t('session.durationUnknown') : formatDuration(item.durationMs, t)}`).join('; ')}` },
        data.sources.map(item => h('div', { key: item.key, className: 'dsh-search-index-bar-row' },
          coloredBadge(t(item.label), item.key),
          h('div', { className: 'dsh-search-index-bar-track', 'aria-hidden': true }, h('span', { style: { width: `${maxTime > 0 ? item.durationMs / maxTime * 100 : 0}%`, backgroundColor: item.color } })),
          h('div', { className: 'dsh-search-index-bar-value' }, h('strong', null, item.calls > 0 && item.timedCalls === 0 ? t('session.durationUnknown') : formatDuration(item.durationMs, t)),
            h('span', { className: 'dsh-search-index-muted' }, `${number(item.timedCalls)} / ${number(item.calls)} ${t('session.timedShort')}`)))))
        : h('p', { className: 'dsh-search-index-chart-empty', role: 'status' }, t('session.chartEmpty')),
      h('p', { className: 'dsh-search-index-muted' }, t('session.timingHint'))));
}
function DirectoryChart({ data, t, id }) {
  const maxCalls = data.directories[0]?.calls || 0;
  return h('section', { className: 'dsh-search-index-panel', 'aria-labelledby': `${id}-directory-chart` },
    h('h3', { id: `${id}-directory-chart` }, t('session.directoryChart')),
    data.directories.length ? h('div', { className: 'dsh-search-index-directory-bars' }, data.directories.map((row, index) => h('div', { key: row.path, className: 'dsh-search-index-directory-bar' },
      h('span', { className: 'dsh-search-index-directory-rank', 'aria-hidden': true }, index + 1),
      h('div', { className: 'dsh-search-index-directory-info' }, h('span', { title: row.path, className: 'dsh-search-index-directory-path' }, row.path),
        h('div', { className: 'dsh-search-index-bar-track', 'aria-hidden': true }, h('span', { style: { width: `${row.calls / maxCalls * 100}%` } }))),
      h('div', { className: 'dsh-search-index-bar-value' }, h('strong', null, `${row.calls.toLocaleString()} ${t('session.callUnit')}`),
        h('span', { className: 'dsh-search-index-muted' }, row.timedCalls === 0 ? t('session.durationUnknown') : formatDuration(row.durationMs, t))))))
      : h('p', { className: 'dsh-search-index-chart-empty', role: 'status' }, t('session.noDirectories')),
    h('p', { className: 'dsh-search-index-muted' }, t('session.topHint')));
}
function SessionTable({ title, columns, rows, empty, id }) {
  return h('section', { className: 'dsh-search-index-session-table', 'aria-labelledby': id },
    h('h3', { id }, title), rows.length ? h('div', { className: 'dsh-search-index-table-scroll', tabIndex: 0, role: 'region', 'aria-label': title },
      h('table', null, h('thead', null, h('tr', null, columns.map((label, index) => h('th', { key: index, scope: 'col' }, label)))),
        h('tbody', null, rows.map(({ key, cells }) => h('tr', { key }, cells.map((cell, index) => h('td', { key: index }, cell)))))))
      : h('p', { className: 'dsh-search-index-muted', role: 'status' }, empty));
}
function SymbolQueryCell({ record, t }) {
  if (!['symbol_query', 'symbol_index'].includes(record.tool)) return [record.pattern, record.include].filter(value => value !== undefined).join(' · ') || t('unavailable');
  const selectors = ['symbol', 'kind', 'namespace', 'tag', 'method'].filter(key => record[key] !== undefined);
  return h('div', null,
    record.action && h('strong', null, `${t(`session.action.${record.action}`)} (${record.action})`),
    selectors.map(key => h('div', { key }, `${key}: ${record[key]}`)),
    (record.symbolState || record.symbolProvider || record.snapshotBuiltAt) && h('div', { className: 'dsh-search-index-muted' },
      `${t('session.symbolSnapshot')}: `, record.symbolState ? t(`symbolsState.${record.symbolState}`) : t('unavailable'),
      record.symbolProvider ? ` · ${record.symbolProvider}` : '', record.snapshotBuiltAt ? ` · ${timestamp(record.snapshotBuiltAt, t)}` : ''));
}
function SymbolSessionSummary({ view, t, id }) {
  const summary = view.summary, available = hasSymbolSummary(view), number = value => value.toLocaleString();
  const kpis = available ? [
    ['session.symbolQueries', number(summary.symbolQueryCalls), `${number(summary.symbolTimedCalls)} / ${number(summary.symbolQueryCalls)} ${t('session.timedShort')}`],
    ['session.symbolUsed', number(summary.symbolsCalls), 'symbol_query'],
    ['session.symbolTime', summary.symbolQueryCalls > 0 && summary.symbolTimedCalls === 0 ? t('session.durationUnknown') : formatDuration(summary.symbolDurationMs, t), t('session.symbolTimeHint')],
    ['session.symbolManagement', number(summary.symbolIndexCalls), 'symbol_index · status / build / cancel / clear']
  ] : [];
  return h('section', { className: 'dsh-search-index-panel dsh-search-index-symbol-summary', 'aria-labelledby': `${id}-symbol-summary` },
    h('div', { className: 'dsh-search-index-panel-heading' }, h('h3', { id: `${id}-symbol-summary` }, t('session.symbolSummary')),
      h('span', { className: 'dsh-search-index-muted' }, t('session.summaryScope'))),
    available ? h(React.Fragment || 'div', null,
      h('p', { className: 'dsh-search-index-muted' }, `${t('session.symbolSince')}: ${timestamp(view.symbolsCollectionStartedAt, t)}`),
      h('dl', { className: 'dsh-search-index-kpis' }, kpis.map(([label, value, hint]) => h('div', { key: label, className: 'dsh-search-index-kpi dsh-search-index-tone-symbols' },
        h('dt', null, t(label)), h('dd', null, value), h('div', { className: 'dsh-search-index-muted' }, hint)))),
      h('div', { className: 'dsh-search-index-summary-tags' }, [
        ['session.symbolResults', summary.symbolsResultCalls, 'symbols'], ['session.symbolZero', summary.symbolsZeroResultCalls, 'symbols'],
        ['session.symbolFailures', summary.symbolFailedCalls, 'error'], ['session.symbolCancelled', summary.symbolCancelledCalls, 'scan']
      ].map(([label, value, tone]) => coloredBadge(`${t(label)} ${number(value)}`, tone, label))))
      : h('p', { className: 'dsh-search-index-notice', role: 'status' }, t('session.symbolLegacy')),
    h('p', { className: 'dsh-search-index-muted' }, t('session.symbolHint')),
    h('p', { className: 'dsh-search-index-muted' }, t('session.symbolScopeHint')));
}
function OutsideDirectoryRanking({ view, state, controller, t, id }) {
  const available = Array.isArray(view.outsideDirectories);
  const rows = available ? [...view.outsideDirectories].sort((a, b) => (state.outsideSort === 'durationMs'
    ? (b.durationMs ?? -1) - (a.durationMs ?? -1) || b.calls - a.calls
    : b.calls - a.calls || (b.durationMs ?? -1) - (a.durationMs ?? -1)) || (b.lastAt ?? 0) - (a.lastAt ?? 0) || a.path.localeCompare(b.path)) : [];
  const number = value => value.toLocaleString();
  return h('section', { className: 'dsh-search-index-panel dsh-search-index-outside', 'aria-labelledby': `${id}-outside` },
    h('div', { className: 'dsh-search-index-panel-heading' }, h('h3', { id: `${id}-outside` }, t('session.outsideRanking')),
      available && h('div', { className: 'dsh-search-index-outside-sort' }, h('label', { htmlFor: `${id}-outside-sort` }, t('session.outsideSort')),
        h('select', { id: `${id}-outside-sort`, value: state.outsideSort, onChange: event => controller.sortOutside(event.target.value) },
          h('option', { value: 'calls' }, t('session.outsideSortCalls')), h('option', { value: 'durationMs' }, t('session.outsideSortTime'))))),
    h('p', { className: 'dsh-search-index-muted' }, t('session.outsideHint')),
    h('p', { className: 'dsh-search-index-muted' }, t('session.outsideConfigHint')),
    h('p', { className: 'dsh-search-index-muted' }, t('session.timing')),
    !available && h('p', { className: 'dsh-search-index-notice', role: 'status' }, t('session.outsideMissing')),
    state.addError && h('p', { className: 'dsh-search-index-error', role: 'alert' }, t(state.addError.key), state.addError.detail ? ` ${state.addError.detail}` : ''),
    state.addNotice && h('div', { className: 'dsh-search-index-notice', role: 'status' },
      h('p', null, t(state.addNotice.added ? 'session.outsideAdded' : 'session.outsideAlready')),
      h('p', { className: 'dsh-search-index-outside-path' }, `${t('session.outsideWorkspace')}: ${state.addNotice.workspace}`),
      h('p', { className: 'dsh-search-index-outside-path' }, state.addNotice.path),
      state.addNotice.building && h('p', null, t('session.outsideBuild'))),
    available && h(SessionTable, { title: t('session.outsideRanking'), id: `${id}-outside-table`,
      columns: ['session.directory', 'session.outsideWorkspace', 'session.visits', 'session.elapsed', 'session.outsideLast', 'session.outsideAction'].map(t),
      empty: t('session.outsideEmpty'), rows: rows.map(row => ({ key: `${row.workspace}\u0000${row.path}`, cells: [
        h('span', { className: 'dsh-search-index-outside-path' }, row.path), h('span', { className: 'dsh-search-index-outside-path' }, row.workspace), number(row.calls),
        h('div', null, formatDuration(row.durationMs, t), h('div', { className: 'dsh-search-index-muted' }, `${t('session.outsideTimed')}: ${number(row.timedCalls)} / ${number(row.calls)}`)),
        timestamp(row.lastAt, t), row.status === 'available' ? h('button', { type: 'button', disabled: !!state.adding || !!controller.addOperation || state.busy || !controller.active || !controller.settingsRemote?.addRoot,
          'aria-label': `${t('session.outsideAdd')}: ${row.path} · ${t('session.outsideWorkspace')}: ${row.workspace}`, onClick: () => controller.addRoot(row) }, t(state.adding === row ? 'session.outsideAdding' : 'session.outsideAdd'))
          : coloredBadge(t(`session.outsideStatus.${row.status}`), row.status === 'covered' ? 'index' : 'scan')
      ] })) }),
    available && view.outsideDirectoriesTruncated && h('p', { className: 'dsh-search-index-notice', role: 'status' }, t('session.outsideLimit')));
}
/** Path-index efficiency: only rows that reported the wait/match split. */
function IndexTimingSummary({ view, t, id }) {
  const summary = view.summary, available = hasIndexTiming(view), number = value => value.toLocaleString();
  if (summary.indexCalls === 0) return null;
  const average = available && summary.indexTimedCalls > 0
    ? (list, key) => formatDuration(Math.round(list[key] / list.indexTimedCalls), t) : () => t('session.durationUnknown');
  const hitRate = summary.indexCalls > 0 ? summary.indexResultCalls / summary.indexCalls : null;
  const kpis = available ? [
    ['session.indexMatchTime', average(summary, 'indexMatchMs'), t('session.indexMatchHint')],
    ['session.indexWaitTime', average(summary, 'indexWaitMs'), t('session.indexWaitHint')],
    ['session.indexHitRate', hitRate === null ? t('unavailable') : `${(hitRate * 100).toLocaleString(undefined, { maximumFractionDigits: 1 })}%`, `${number(summary.indexResultCalls)} / ${number(summary.indexCalls)}`],
    ['session.indexSlowest', summary.indexTimedCalls > 0 ? formatDuration(summary.indexMatchMaxMs, t) : t('session.durationUnknown'), t('session.indexSlowestHint')]
  ] : [];
  return h('section', { className: 'dsh-search-index-panel dsh-search-index-index-summary', 'aria-labelledby': `${id}-index-summary` },
    h('div', { className: 'dsh-search-index-panel-heading' }, h('h3', { id: `${id}-index-summary` }, t('session.indexSummary')),
      h('span', { className: 'dsh-search-index-muted' }, t('session.summaryScope'))),
    available && h('dl', { className: 'dsh-search-index-kpis' }, kpis.map(([label, value, hint]) => h('div', { key: label, className: 'dsh-search-index-kpi dsh-search-index-tone-index' },
      h('dt', null, t(label)), h('dd', null, value), h('div', { className: 'dsh-search-index-muted' }, hint)))),
    available && h('div', { className: 'dsh-search-index-summary-tags' }, [
      ['session.indexTimed', summary.indexTimedCalls, 'index'], ['session.indexRebuilt', summary.indexRebuiltCalls, 'scan']
    ].map(([label, value, tone]) => coloredBadge(`${t(label)} ${number(value)}`, tone, label))),
    !available && h('p', { className: 'dsh-search-index-notice', role: 'status' }, t('session.indexLegacy')),
    h('p', { className: 'dsh-search-index-muted' }, t('session.indexHint')));
}
function SessionSearchContent({ t, controller }) {
  const state = React.useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const id = React.useId();
  const view = state.view, summary = view && view.summary;
  const selected = selectSessionRows(view, state.filters);
  const charts = React.useMemo(() => buildSessionCharts(selected.records), [view, state.filters]);
  const metric = (label, value) => h('div', { key: label }, h('dt', null, t(label)), h('dd', null, value));
  const number = value => value.toLocaleString();
  const option = (value, label) => h('option', { key: value, value }, label);
  const filters = state.filters;
  const limits = view && (view.truncated || view.droppedRecords > 0 || view.retainedRecords > view.records.length || selected.directoryTruncated);
  return h('section', { className: 'dsh-search-index dsh-search-index-session', 'aria-labelledby': `${id}-session-title`, 'aria-busy': state.busy },
    h('div', { className: 'dsh-search-index-session-heading' }, h('h2', { id: `${id}-session-title` }, t('title')),
      h('button', { type: 'button', disabled: state.busy || !state.sessionId || !controller.active, onClick: () => controller.refresh() }, t(state.busy ? 'reading' : 'session.refresh'))),
    h('p', { className: 'dsh-search-index-muted' }, t('session.description')),
    h('p', { className: 'dsh-search-index-muted' }, t('session.history')),
    !state.sessionId && h('p', { role: 'status' }, t('session.noId')),
    state.busy && !view && h('p', { role: 'status' }, t('session.loading')),
    state.error && h('p', { className: 'dsh-search-index-error', role: 'alert' }, t(state.error.key), state.error.detail ? ` ${state.error.detail}` : ''),
    state.error?.key === 'session.unavailable' && h('p', { className: 'dsh-search-index-notice', role: 'status' }, t('session.restartHint')),
    view && view.persistenceError && h('p', { className: 'dsh-search-index-error', role: 'alert' }, t('session.persistence'), ` ${view.persistenceError}`),
    view && h('dl', { className: 'dsh-search-index-metadata' },
      metric('session.since', timestamp(view.collectionStartedAt, t)), metric('session.window', timestamp(view.windowStartedAt, t)),
      metric('session.updated', timestamp(state.updatedAt, t)), metric('session.displayed', `${number(selected.records.length)} / ${number(view.records.length)}`)),
    limits && h('p', { className: 'dsh-search-index-notice', role: 'status' }, t('session.truncated'),
      ` ${t('session.retained')}: ${number(view.retainedRecords)}; ${t('session.dropped')}: ${number(view.droppedRecords)}; ${t('session.rowLimits')}: ${SESSION_RECORD_LIMIT} / ${SESSION_DIRECTORY_LIMIT}.`),
    summary && h('section', { className: 'dsh-search-index-session-summary', 'aria-labelledby': `${id}-summary` },
      h('div', { className: 'dsh-search-index-panel-heading' }, h('h3', { id: `${id}-summary` }, t('session.summary')), h('span', { className: 'dsh-search-index-muted' }, t('session.summaryScope'))),
      h('dl', { className: 'dsh-search-index-kpis' }, [
        ['session.calls', number(summary.accessCalls), 'access', `${t('session.timed')}: ${number(summary.timedCalls)} / ${number(summary.accessCalls)}`],
        ['session.searches', number(summary.searchCalls), 'grep', `${summary.accessCalls > 0 ? (summary.searchCalls / summary.accessCalls * 100).toLocaleString(undefined, { maximumFractionDigits: 1 }) + '%' : t('unavailable')} ${t('session.searchSubset')}`],
        ['session.duration', summary.searchCalls > 0 && summary.timedCalls === 0 ? t('session.durationUnknown') : formatDuration(summary.searchDurationMs, t), 'scan', `${t('session.toolDuration')}: ${summary.accessCalls > 0 && summary.timedCalls === 0 ? t('session.durationUnknown') : formatDuration(summary.toolDurationMs, t)}`],
        ['session.indexRate', summary.indexRate === null ? t('unavailable') : `${(summary.indexRate * 100).toLocaleString(undefined, { maximumFractionDigits: 1 })}%`, 'index', `${number(summary.indexCalls)} / ${number(summary.indexCalls + summary.scanCalls)} ${t('session.knownPaths')}`]
      ].map(([label, value, tone, hint]) => h('div', { key: label, className: `dsh-search-index-kpi dsh-search-index-tone-${tone}` },
        h('dt', null, t(label)), h('dd', null, value), h('div', { className: 'dsh-search-index-muted' }, hint)))),
      h('div', { className: 'dsh-search-index-summary-tags', 'aria-label': t('session.quality') },
        [['session.index', summary.indexCalls, 'index'], ['session.scan', summary.scanCalls, 'scan'], ['session.grep', summary.grepCalls, 'grep'],
          ['session.unknown', summary.unknownCalls, 'unknown'], ['session.withResults', summary.indexResultCalls, 'index'], ['session.zero', summary.zeroResultCalls, 'unknown'],
          ['session.outside', summary.outsideRootCalls, 'scan'], ['session.excluded', summary.excludedDirectoryCalls, 'access'],
          ['session.failures', summary.failedCalls, 'error'], ['session.cancelled', summary.cancelledCalls, 'scan']].map(([label, value, tone]) => coloredBadge(`${t(label)} ${number(value)}`, tone, label))),
      h('details', { className: 'dsh-search-index-explanation' }, h('summary', null, t('session.collection')),
        h('p', { className: 'dsh-search-index-muted' }, t('session.evidence')), h('p', { className: 'dsh-search-index-muted' }, t('session.timing')))),
    view && h(SymbolSessionSummary, { view, t, id }),
    view && h(IndexTimingSummary, { view, t, id }),
    view && h(OutsideDirectoryRanking, { view, state, controller, t, id }),
    view && view.retainedRecords === 0 && h('p', { className: 'dsh-search-index-notice', role: 'status' }, t('session.empty')),
    view && h('fieldset', { className: 'dsh-search-index-session-filters' }, h('legend', null, t('session.filters')),
      h('div', { className: 'dsh-search-index-field' }, h('label', { htmlFor: `${id}-source` }, t('session.source')),
        h('select', { id: `${id}-source`, value: filters.source, onChange: event => controller.filter('source', event.target.value) }, option('all', t('session.all')), SOURCES.map(source => option(source, sourceLabel(source, t))))),
      h('div', { className: 'dsh-search-index-field' }, h('label', { htmlFor: `${id}-coverage` }, t('session.pathFilter')),
        h('select', { id: `${id}-coverage`, value: filters.coverage, onChange: event => controller.filter('coverage', event.target.value) }, option('all', t('session.all')), option('external', t('session.external')), COVERAGE.map(kind => option(kind, scopeLabel(kind, t))))),
      h('div', { className: 'dsh-search-index-field' }, h('label', { htmlFor: `${id}-text` }, t('session.textFilter')),
        h('input', { id: `${id}-text`, type: 'search', value: filters.text, maxLength: SESSION_TEXT_LIMIT, autoComplete: 'off', spellCheck: false,
          'aria-describedby': `${id}-filter-hint`, onChange: event => controller.filter('text', event.target.value) })),
      h('button', { type: 'button', disabled: !selected.filtered, onClick: () => controller.resetFilters() }, t('session.reset'))),
    view && h('p', { id: `${id}-filter-hint`, className: 'dsh-search-index-muted' }, t('session.filterHint'), ` ${t('session.filterLimit')}`),
    selected.filtered && h('p', { className: 'dsh-search-index-notice', role: 'status' }, t('session.partial')),
    view && h('div', { className: 'dsh-search-index-panel-heading' }, h('h3', null, t('session.chartScope')),
      h('span', { className: 'dsh-search-index-muted' }, `${t('session.displayed')}: ${number(selected.records.length)} / ${number(view.records.length)}`)),
    view && h(SourceCharts, { data: charts, t, id }), view && h(DirectoryChart, { data: charts, t, id }),
    view && h('details', { className: 'dsh-search-index-explanation' }, h('summary', null, t('session.statusLegend')),
      h('div', { className: 'dsh-search-index-summary-tags' }, COVERAGE.map(kind => coloredBadge(scopeLabel(kind, t), ({ 'indexed-root': 'index', 'outside-roots': 'scan', 'excluded-directory': 'access', unknown: 'unknown' })[kind], kind)),
        ['success', 'error', 'cancelled'].map(status => coloredBadge(t(`session.${status === 'error' ? 'failures' : status}`), status === 'success' ? 'index' : status === 'error' ? 'error' : 'scan', status))),
      h('p', { className: 'dsh-search-index-muted' }, t('session.chartHint'))),
    view && h('p', { className: 'dsh-search-index-muted' }, t('session.detailsHint')),
    view && h(SessionTable, { title: t('session.directories'), id: `${id}-directories`,
      columns: ['session.directory', 'session.visits', 'session.searches', 'session.elapsed', 'session.outside', 'session.excluded'].map(t),
      empty: t(selected.filtered ? 'session.noMatches' : 'session.noDirectories'),
      rows: selected.directories.map(row => ({ key: row.path, cells: [row.path, number(row.calls), number(row.searchCalls), formatDuration(row.durationMs, t), number(row.outsideRootCalls), number(row.excludedDirectoryCalls)] })) }),
    view && h(SessionTable, { title: t('session.queries'), id: `${id}-queries`,
      columns: ['session.time', 'session.tool', 'session.source', 'session.path', 'session.symbolQuery', 'session.elapsed', 'session.outcome', 'session.reason'].map(t),
      empty: t(selected.filtered ? 'session.noMatches' : 'session.empty'),
      rows: selected.records.map((record, index) => ({ key: `${record.id}-${index}`, cells: [timestamp(record.at, t), h('span', { className: 'dsh-search-index-tool-name' }, record.tool), coloredBadge(sourceLabel(record.source, t, record.tool), recordVisual(record)),
        h('div', null, record.scopePaths.map((path, index) => h('div', { key: index }, path)), record.coverage.map((item, index) => h('div', { key: `scope-${index}`, className: 'dsh-search-index-coverage-row' }, coloredBadge(scopeLabel(item.kind, t), ({ 'indexed-root': 'index', 'outside-roots': 'scan', 'excluded-directory': 'access', unknown: 'unknown' })[item.kind]), h('span', { className: 'dsh-search-index-muted' }, item.path)))),
        h(SymbolQueryCell, { record, t }), h('div', null, formatDuration(record.durationMs, t),
          // A single call's split, so the average above can be traced to a row.
          count(record.indexMatchMs) && h('div', { className: 'dsh-search-index-muted' },
            `${t('session.indexMatchShort')}: ${formatDuration(record.indexMatchMs, t)} · ${t('session.indexWaitShort')}: ${formatDuration(record.indexWaitMs, t)}`,
            record.indexRebuilt === true ? ` · ${t('session.indexRebuiltShort')}` : '')),
        h('div', null, coloredBadge(t(`session.${record.status === 'error' ? 'failures' : record.status}`), record.status === 'success' ? 'index' : record.status === 'error' ? 'error' : 'scan'),
          record.status === 'success' && record.total !== null && h('div', { className: 'dsh-search-index-muted' }, `${t('session.results')}: ${number(record.total)}`)), reasonLabel(record.reason, t)] })) }));
}
function SessionSearchPage({ t, analyticsRemote, settingsRemote, sessionId }) {
  // Controller identity changes before render, so switching sessions never paints another session's metadata.
  const controller = React.useMemo(() => new SessionSearchController(analyticsRemote, { sessionId, settingsRemote }), [analyticsRemote, settingsRemote, sessionId]);
  React.useEffect(() => bindSessionVisibility(controller), [controller]);
  return h(SessionSearchContent, { t, controller });
}

const REMOTE_PACKAGE = '@local/dsh-search-index/settings';
// The Gateway client requires strict input codecs. Host validation remains authoritative.
function requestSchema(method) {
  const workspace = () => z.string().min(1).max(4096);
  if (method === 'read') return z.strictObject({ workspace: workspace().optional() });
  if (method === 'addRoot') return z.strictObject({ workspace: workspace(), path: workspace(), expectedRevision: z.number().int().min(0) });
  if (method === 'save') return z.strictObject({
    workspace: workspace(), expectedRevision: z.number().int().min(0),
    policy: z.strictObject({ extraRoots: z.array(z.string()).max(32), excludes: z.array(z.string()).max(64),
      ttlMs: z.number().int().min(1000).max(86400000),
      symbols: z.strictObject({ enabled: z.boolean(), autoUpdate: z.boolean().optional(), provider: z.string().max(40), sourceDirs: z.array(z.string().max(260)).max(32),
        callMacros: z.array(z.string().max(64)).max(64), identMacros: z.array(z.string().max(64)).max(64) }).optional() })
  });
  return z.strictObject({ workspace: workspace() });
}
const descriptors = ['read', 'save', 'rebuild', 'clear', 'cancel', 'symbolBuild', 'symbolCancel', 'symbolClear', 'addRoot'].map(method => ({
  namespace: 'searchIndexSettings', service: 'searchIndexSettings', method,
  id: `${REMOTE_PACKAGE}#searchIndexSettings/${method}`,
  invocation: { kind: 'direct' },
  parameters: [{ name: 'request', wire: 'request', source: 'json', codec: {
    mode: 'strict', typeSymbol: `${REMOTE_PACKAGE}#${method}Request`, create: () => requestSchema(method)
  } }],
  result: { mode: 'strict', typeSymbol: `${REMOTE_PACKAGE}#View`, create: () => z.json() },
  ...(method === 'rebuild' || method === 'symbolBuild' ? { cancellation: { parameter: 'signal' } } : {})
}));
const ANALYTICS_PACKAGE = '@local/dsh-search-index/analytics';
const analyticsDescriptors = [{
  namespace: 'searchIndexAnalytics', service: 'searchIndexAnalytics', method: 'read',
  id: `${ANALYTICS_PACKAGE}#searchIndexAnalytics/read`, invocation: { kind: 'direct' },
  parameters: [{ name: 'request', wire: 'request', source: 'json', codec: {
    mode: 'strict', typeSymbol: `${ANALYTICS_PACKAGE}#ReadRequest`,
    create: () => z.strictObject({ sessionId: z.string().min(1).max(256), limit: z.number().int().min(1).max(SESSION_RECORD_LIMIT).optional() })
  } }],
  result: { mode: 'strict', typeSymbol: `${ANALYTICS_PACKAGE}#View`, create: () => z.json() },
  cancellation: { parameter: 'signal' }
}];
const inject = ['slots', 'locale', 'typert', 'remote'];
async function apply(ctx) {
  const t = ctx.locale.bind(NS);
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'search-index: dictionaries');
  ctx.effect(() => {
    if (typeof document === 'undefined' || document.querySelector(`style[data-plugin-css="${CSS_TOKEN}"]`)) return;
    const tag = document.createElement('style');
    tag.dataset.plugin = '@local/dsh-search-index';
    tag.dataset.pluginCss = CSS_TOKEN;
    tag.textContent = CSS;
    document.head.appendChild(tag);
    return () => tag.remove();
  }, 'search-index: styles');
  // $mount both registers Typert descriptors and installs remote.<namespace> services.
  // Registering only typert.remotes would leave the following injection pending forever.
  const disposeRemote = await ctx.remote.$mount({ package: REMOTE_PACKAGE, descriptors });
  ctx.inject(['remote.searchIndexSettings'], ready => {
    const mounted = ready || ctx;
    const controller = new SearchIndexController(mounted.remote.searchIndexSettings, { t });
    mounted.effect(() => () => controller.dispose(), 'search-index: settings controller');
    // The installed settings shell declares settings.section, not settings.item.
    mounted.slots.inject('settings.section', () => mounted.slots.register({
      name: 'settings.section', id: 'search-index', order: 25, label: () => t('title'), locale: NS,
      inject: () => ({ t, controller })
    }, IndexPage));
  });
  let disposeAnalytics;
  try {
    disposeAnalytics = await ctx.remote.$mount({ package: ANALYTICS_PACKAGE, descriptors: analyticsDescriptors });
  } catch (error) {
    await disposeRemote();
    throw error;
  }
  // Slot inject factories retain this Cordis scope. Sibling scopes do not grant
  // access to settings; declare both services used by the conversation factory.
  ctx.inject(['remote.searchIndexAnalytics', 'remote.searchIndexSettings'], ready => {
    const mounted = ready || ctx;
    // Official session list slot: the host owns labels, active tab selection,
    // automatic sessionId props and subtree teardown. No DOM insertion.
    mounted.slots.inject('conversation.view', () => mounted.slots.register({
      name: 'conversation.view', id: 'search-index', order: 30, label: () => t('title'), locale: NS,
      inject: () => ({ t, analyticsRemote: mounted.remote.searchIndexAnalytics, settingsRemote: mounted.remote.searchIndexSettings })
    }, SessionSearchPage));
  });
  return async () => {
    try { await disposeAnalytics(); } finally { await disposeRemote(); }
  };
}
exports.apply = apply;
exports.inject = inject;
exports.NS = NS;
exports.SearchIndexController = SearchIndexController;
exports.IndexPage = IndexPage;
exports.validateDraft = validateDraft;
exports.isAbsolutePath = isAbsolutePath;
exports.descriptors = descriptors;
exports.locales = { zh, en };
exports.SessionSearchController = SessionSearchController;
exports.SessionSearchPage = SessionSearchPage;
exports.SessionSearchContent = SessionSearchContent;
exports.OutsideDirectoryRanking = OutsideDirectoryRanking;
exports.validSessionView = validSessionView;
exports.bindSessionVisibility = bindSessionVisibility;
exports.selectSessionRows = selectSessionRows;
exports.buildSessionCharts = buildSessionCharts;
exports.analyticsDescriptors = analyticsDescriptors;
exports.sessionLimits = { records: SESSION_RECORD_LIMIT, directories: SESSION_DIRECTORY_LIMIT, text: SESSION_TEXT_LIMIT };
