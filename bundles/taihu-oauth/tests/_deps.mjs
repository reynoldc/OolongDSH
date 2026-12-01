/**
 * 测试依赖装配（两个测试脚本共用）。
 *
 * 把 lib/ 复制进 `.deps/lib/`，依赖按需下载到 `.deps/node_modules/`，这样源码里的
 * bare import（schemastery / zod / dsh-storage-domain / cordis）解析到测试自备的那套
 * dsh 生态，而不是 profile 里装的那套，测试因此与宿主安装解耦、可离线复跑。
 *
 * **版本可切换**：整条依赖线由 `TAIHU_TEST_DSH_VERSION` 决定（默认 dsh 的 next 线）。
 * 0.2.1-rc.2 起上游有三处与插件相关的变动，必须对两套生态都能跑：
 *   1. `@deepseek-ai/dsh-invariants` 整包下线（invariant companion 机制移除）；
 *   2. `cordis` 4.0.4 → 4.0.5、`schemastery` 3.18.4 → 3.18.5、`cosmokit` 1.8.5 → 1.8.6；
 *   3. `dsh-settings` 的 configForms 去掉 client 侧 `persistence`（非 loopback 页面不再降级为内存表单）。
 * 0.2.1-rc.3 / rc.4 / rc.5 与 0.2.1-rc.2 的配套依赖版本**完全相同**，因此每条都单独登记
 * （而不是靠未知版本的兜底分支：那样会打一条误导性日志，且本表就是"换 dsh 版本时先改这里"的地方）。
 * 0.2.2-rc.1 把配套抬了一档：cordis 4.1.0 / schemastery 3.19.0 / cosmokit 1.9.0（仍无 dsh-invariants）。
 *
 * 用法：
 *   node tests/adapt-dsh-017.test.mjs                       # 默认 0.2.2-rc.5
 *   TAIHU_TEST_DSH_VERSION=0.2.0-rc.2 node tests/...        # 回归旧线
 */
import { readFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(HERE, '..');
export const DEPS = join(ROOT, '.deps');
const MIRROR = 'https://mirrors.tencent.com/npm';

/** dsh 生态版本线（决定下面所有 @deepseek-ai 包的版本与配套 cordis/schemastery/cosmokit）。 */
export const DSH_VERSION = process.env.TAIHU_TEST_DSH_VERSION || '0.2.2-rc.5';

/**
 * 各 dsh 版本线对应的配套依赖版本。
 * dsh-invariants 只有 0.2.0 线还有；0.2.1 起上游下线，装它会 404（实测只有 40 字节的错误体）。
 */
const COMPANIONS = {
  '0.2.0-rc.2': { cordis: '4.0.4', schemastery: '3.18.4', cosmokit: '1.8.5', invariants: true },
  '0.2.1-rc.2': { cordis: '4.0.5', schemastery: '3.18.5', cosmokit: '1.8.6', invariants: false },
  // rc.3 / rc.4 / rc.5 的配套与 rc.2 逐项相同（已在各版安装树里核对过包版本）。
  '0.2.1-rc.3': { cordis: '4.0.5', schemastery: '3.18.5', cosmokit: '1.8.6', invariants: false },
  '0.2.1-rc.4': { cordis: '4.0.5', schemastery: '3.18.5', cosmokit: '1.8.6', invariants: false },
  '0.2.1-rc.5': { cordis: '4.0.5', schemastery: '3.18.5', cosmokit: '1.8.6', invariants: false },
  // 0.2.2 抬档：cordis 4.x minor、schemastery 3.19、cosmokit 1.9（已在安装树里核对）。
  '0.2.2-rc.1': { cordis: '4.1.0', schemastery: '3.19.0', cosmokit: '1.9.0', invariants: false },
  // rc.2 ~ rc.5 的配套与 0.2.2-rc.1 逐项相同（在 rc.5 安装树里核对过 cordis/schemastery/cosmokit）。
  '0.2.2-rc.2': { cordis: '4.1.0', schemastery: '3.19.0', cosmokit: '1.9.0', invariants: false },
  '0.2.2-rc.3': { cordis: '4.1.0', schemastery: '3.19.0', cosmokit: '1.9.0', invariants: false },
  '0.2.2-rc.4': { cordis: '4.1.0', schemastery: '3.19.0', cosmokit: '1.9.0', invariants: false },
  '0.2.2-rc.5': { cordis: '4.1.0', schemastery: '3.19.0', cosmokit: '1.9.0', invariants: false },
};

function companionsFor(version) {
  const known = COMPANIONS[version];
  if (known) return known;
  // 未知线按 0.2.1 起的形态试：dsh-invariants 已下线。
  console.log(`--- 未登记的 dsh 版本 ${version}，按 0.2.1+ 形态装配配套依赖 ---`);
  return { cordis: 'latest', schemastery: 'latest', cosmokit: 'latest', invariants: false };
}

/** 组装 PKGS：dsh 生态包统一跟 DSH_VERSION，cordis/schemastery/cosmokit 用该线的配套版本。 */
export function packagesFor(version = DSH_VERSION) {
  const c = companionsFor(version);
  const pkgs = {
    '@deepseek-ai/cordis': c.cordis,
    '@deepseek-ai/schemastery': c.schemastery,
    '@deepseek-ai/cosmokit': c.cosmokit,
    '@deepseek-ai/dsh-settings': version,
    '@deepseek-ai/dsh-storage-domain': version,
    '@deepseek-ai/dsh-storage': version,
    '@deepseek-ai/dsh-util-values': version,
    '@deepseek-ai/dsh-brand': version,
    '@deepseek-ai/dsh-session': version,
    zod: '4.4.3',
  };
  if (c.invariants) pkgs['@deepseek-ai/dsh-invariants'] = version;
  return pkgs;
}

/** 下载一个包到 `.deps/node_modules/<name>`（先删后装，保证版本准确）。 */
function fetchPackage(scope, name, version) {
  const dest = join(scope, name);
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(name.startsWith('@') ? join(scope, name.split('/')[0]) : scope, { recursive: true });
  mkdirSync(dest, { recursive: true });
  const tgz = join(DEPS, `${name.replace('/', '-')}-${version}.tgz`);
  const short = name.split('/').pop();
  execFileSync('curl', ['-sSL', '--max-time', '120', `${MIRROR}/${name.replace('/', '%2F')}/-/${short}-${version}.tgz`, '-o', tgz]);
  // 源上不存在的包会返回 40 字节的错误体，tar 解包会报 "not in gzip format"；
  // 这里先查魔数，好把「包不存在」与「网络问题」区分开，报错才看得懂。
  const head = readFileSync(tgz).subarray(0, 2);
  if (head.length < 2 || head[0] !== 0x1f || head[1] !== 0x8b) {
    const body = readFileSync(tgz, 'utf8').trim().slice(0, 200);
    throw new Error(`下载 ${name}@${version} 失败（源上可能不存在该版本）: ${body}`);
  }
  execFileSync('tar', ['xzf', tgz, '-C', dest, '--strip-components=1']);
}

/**
 * 幂等地把测试依赖装进 `.deps/`。
 * 既看目录是否存在也比对已装版本：只看路径会让改了版本却沿用旧 `.deps/`，
 * 测试便悄悄跑在旧生态上（假绿）。
 */
export function ensureDeps(version = DSH_VERSION) {
  const scope = join(DEPS, 'node_modules');
  if (!existsSync(join(DEPS, 'package.json'))) {
    mkdirSync(DEPS, { recursive: true });
    execFileSync('bash', ['-c', `printf '%s' '{"name":"taihu-test-deps","private":true,"type":"module"}' > '${join(DEPS, 'package.json')}'`]);
  }
  const pkgs = packagesFor(version);
  const missing = Object.entries(pkgs).filter(([name, want]) => {
    const manifest = join(scope, name, 'package.json');
    if (!existsSync(manifest)) return true;
    try {
      return JSON.parse(readFileSync(manifest, 'utf8')).version !== want;
    } catch {
      return true;
    }
  });
  if (missing.length === 0) return scope;

  console.log(`--- 下载测试依赖 (${missing.length} 个, dsh ${version}) 到 .deps/ ...`);
  for (const [name, want] of missing) {
    fetchPackage(scope, name, want);
    console.log(`    + ${name}@${want}`);
  }
  return scope;
}

/** 把 lib/ 复制进 `.deps/lib/` 再加载，让它解析到测试自备的依赖树，且不污染仓库根。 */
export function stageSource() {
  const dst = join(DEPS, 'lib');
  rmSync(dst, { recursive: true, force: true });
  execFileSync('cp', ['-R', join(ROOT, 'lib'), dst]);
  return dst;
}
