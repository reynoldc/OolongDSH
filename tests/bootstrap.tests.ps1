<#
.SYNOPSIS
    Windows PowerShell 5.1 synthetic safety tests. Never invokes a real installer,
    reads a real desktop profile, starts a Web server, or calls a model.
.EXAMPLE
    powershell.exe -NoProfile -File .\tests\bootstrap.tests.ps1
#>
[CmdletBinding()]
param([string]$TestNode)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$utf8 = New-Object System.Text.UTF8Encoding($false, $true)
$repoRoot = Split-Path -Parent $PSScriptRoot
$bootstrap = Join-Path $repoRoot 'bootstrap.ps1'
$bundleCatalogPath = Join-Path $repoRoot 'scripts/bundles.json'
$catalog = Get-Content -LiteralPath $bundleCatalogPath -Raw -Encoding UTF8 | ConvertFrom-Json
$bundles = @($catalog)
$bundleNames = @($bundles | ForEach-Object { $_.name })
if (($bundleNames -join '|') -cne '@local/dsh-search-index|@local/dsh-ue-tools|@local/dsh-oolong-preset|@local/dsh-workspace-mcp') {
    throw 'The shipped catalog must include all four OolongDSH bundles in installation order.'
}
$tokens = $null
$parseErrors = $null
[System.Management.Automation.Language.Parser]::ParseFile($bootstrap, [ref]$tokens, [ref]$parseErrors) | Out-Null
if (@($parseErrors).Count) { throw ($parseErrors | Out-String) }
[System.Management.Automation.Language.Parser]::ParseFile($PSCommandPath, [ref]$tokens, [ref]$parseErrors) | Out-Null
if (@($parseErrors).Count) { throw ($parseErrors | Out-String) }
if (-not $TestNode) {
    $homePath = $env:DSH_HOME
    if ([string]::IsNullOrWhiteSpace($homePath)) { $homePath = Join-Path $HOME '.dsh' }
    $TestNode = Join-Path $homePath 'dsh-runtimes/dsh-primary-runtime/dependencies/node/bin/node.exe'
}
if (-not (Test-Path -LiteralPath $TestNode -PathType Leaf)) { throw 'Supply -TestNode pointing to Node. Only synthetic fixture scripts will be executed.' }
$root = Join-Path ([System.IO.Path]::GetTempPath()) ('oolong-bootstrap-tests-' + [guid]::NewGuid().ToString('N'))
$oldHome = [Environment]::GetEnvironmentVariable('DSH_HOME', 'Process')
$oldMode = [Environment]::GetEnvironmentVariable('ELECTRON_RUN_AS_NODE', 'Process')
$testVariables = @('OOLONG_TEST_LOG', 'OOLONG_TEST_FAIL', 'OOLONG_TEST_PROFILE', 'OOLONG_TEST_PATCH', 'OOLONG_TEST_NO_PACK', 'OOLONG_TEST_CATALOG', 'OOLONG_TEST_SELECTED')
$oldVariables = @{}
foreach ($key in $testVariables) { $oldVariables[$key] = [Environment]::GetEnvironmentVariable($key, 'Process') }
$passed = 0

function Assert {
    param([bool]$Condition, [string]$Message)
    if (-not $Condition) { throw "ASSERTION FAILED: $Message" }
}
function Write-Utf8 {
    param([string]$Path, [string]$Text)
    New-Item -ItemType Directory -Path (Split-Path -Parent $Path) -Force | Out-Null
    $unicodeText = ([string][char]0x4e2d) + [char]0x6587
    [System.IO.File]::WriteAllText($Path, $Text.Replace('UNICODE_TEXT', $unicodeText), $utf8)
}
function Read-Utf8 {
    param([string]$Path)
    return [System.IO.File]::ReadAllText($Path, $utf8)
}
function Profile-Snapshot {
    param([string]$Directory)
    $rows = @(Get-ChildItem -LiteralPath $Directory -Recurse -Force -File | Sort-Object FullName | ForEach-Object {
        ($_.FullName.Substring($Directory.Length)) + ':' + (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash
    })
    return ($rows -join "`n")
}
function New-Fixture {
    param([string]$Name, [string]$Bundles = '["@official/base","@local/unrelated"]', [switch]$NoManifest)
    $env:OOLONG_TEST_FAIL = ''
    $env:OOLONG_TEST_NO_PACK = ''
    $dir = Join-Path $profiles $Name
    New-Item -ItemType Directory -Path $dir | Out-Null
    if (-not $NoManifest) {
        $json = @'
{
  "name":"fixture-profile", "private":true,
  "dependencies":{"@local/unrelated":"1.2.3","unrelated":"2.0.0","@local/dsh-ue-tools":"file:D:/old-source","@local/dsh-oolong-preset":"file:D:/old-preset-source"},
  "devDependencies":{"other-dev":"3.4.5"},
  "unknown":{"empty":[],"one":["UNICODE_TEXT"],"many":[1,2,3],"nested":[[],["x"],[[1],[2,3]]],"null":null,"UpperCase":"A","lowerCase":"b"},
  "dsh":{"unknownDsh":[["nested"]],"profile":{"anotherKey":{"enabled":true},"bundles":BUNDLE_LIST}},
  "scripts":{"postinstall":"do-not-run-this"}
}
'@
        Write-Utf8 (Join-Path $dir 'package.json') ($json.Replace('BUNDLE_LIST', $Bundles))
    }
    Write-Utf8 (Join-Path $dir 'cordis.patch.yml') "# user-owned UNICODE_TEXT patch`n- id: user-row`n  config: {value: keep}`n"
    Write-Utf8 (Join-Path $dir 'cordis.yml') "# user-owned config`nplugins: []`n"
    Write-Utf8 (Join-Path $dir 'workspace-mcp.settings.json') '{"version":1,"revision":0,"bindings":[],"unknown":"UNICODE_TEXT"}'
    Write-Utf8 (Join-Path $dir 'pnpm-lock.yaml') "original lock UNICODE_TEXT`n"
    Write-Utf8 (Join-Path $dir 'node_modules/.modules.yaml') "original modules`n"
    Write-Utf8 (Join-Path $dir 'node_modules/.pnpm-workspace-state-v1.json') '{"original":true}'
    Write-Utf8 (Join-Path $dir 'node_modules/.pnpm/lock.yaml') "original virtual lock`n"
    Write-Utf8 (Join-Path $dir 'node_modules/.pnpm/unrelated/sentinel.txt') 'never delete virtual store'
    Write-Utf8 (Join-Path $dir 'node_modules/@local/unrelated/sentinel.txt') 'never delete other local packages'
    $env:OOLONG_TEST_LOG = Join-Path $root ($Name + '-commands.jsonl')
    $env:OOLONG_TEST_PROFILE = $dir
    $env:OOLONG_TEST_PATCH = (Get-FileHash -LiteralPath (Join-Path $dir 'cordis.patch.yml') -Algorithm SHA256).Hash
    return $dir
}
function Invoke-Fixture {
    param([string]$Name, [string[]]$Extra = @(), [switch]$Fail, [string]$Match, [string[]]$Selected)
    $caught = $null
    $parameters = @{ Profile = $Name; DesktopExecutable = $fixtureNode }
    if ($null -ne $Selected) { $parameters.BundleNames = $Selected }
    for ($i = 0; $i -lt $Extra.Count; $i++) {
        $key = $Extra[$i].TrimStart('-')
        if ($key -eq 'Pnpm') { $i++; $parameters[$key] = $Extra[$i] }
        else { $parameters[$key] = $true }
    }
    try { & $fixtureBootstrap @parameters }
    catch { $caught = $_ }
    if ($Fail) {
        Assert ($null -ne $caught) "Expected failure for $Name"
        if ($Match) { Assert ($caught.Exception.Message -match $Match) "Expected '$Match', got '$($caught.Exception.Message)'" }
    }
    elseif ($null -ne $caught) { throw $caught }
}
function Commands {
    if (-not (Test-Path -LiteralPath $env:OOLONG_TEST_LOG)) { return @() }
    return @(Get-Content -LiteralPath $env:OOLONG_TEST_LOG -Encoding UTF8 | ForEach-Object { $_ | ConvertFrom-Json })
}
function Passed {
    param([string]$Name)
    $script:passed++
    Write-Host "PASS $Name" -ForegroundColor Green
}

try {
    New-Item -ItemType Directory -Path $root | Out-Null
    $fixtureRepo = Join-Path $root 'repo with spaces'
    $fixtureBootstrap = Join-Path $fixtureRepo 'bootstrap.ps1'
    New-Item -ItemType Directory -Path $fixtureRepo | Out-Null
    Copy-Item -LiteralPath $bootstrap -Destination $fixtureBootstrap
    $env:DSH_HOME = Join-Path $root 'synthetic home'
    $profiles = Join-Path $env:DSH_HOME 'profiles'
    New-Item -ItemType Directory -Path $profiles | Out-Null
    $deps = Join-Path $env:DSH_HOME 'dsh-runtimes/dsh-primary-runtime/dependencies'
    $fixtureNode = Join-Path $deps 'node/bin/node.exe'
    New-Item -ItemType Directory -Path (Split-Path -Parent $fixtureNode) -Force | Out-Null
    Copy-Item -LiteralPath $TestNode -Destination $fixtureNode
    $fixtureCatalog = Join-Path $fixtureRepo 'scripts/bundles.json'
    New-Item -ItemType Directory -Path (Split-Path -Parent $fixtureCatalog) -Force | Out-Null
    Copy-Item -LiteralPath $bundleCatalogPath -Destination $fixtureCatalog
    $env:OOLONG_TEST_CATALOG = $fixtureCatalog
    foreach ($bundle in $bundles) {
        Write-Utf8 (Join-Path $fixtureRepo ($bundle.path + '/package.json')) ('{"name":"' + $bundle.name + '","version":"0.1.1"}')
    }
    $builderScript = @'
import fs from 'node:fs';
import path from 'node:path';
const kind = path.basename(process.argv[1]) === 'build-search-client.mjs' ? 'build-search' : 'build-mcp';
const profile = process.env.OOLONG_TEST_PROFILE;
fs.appendFileSync(process.env.OOLONG_TEST_LOG, JSON.stringify({kind,cwd:process.cwd(),backupCount:fs.existsSync(path.join(profile,'oolong-backups')) ? fs.readdirSync(path.join(profile,'oolong-backups')).length : 0}) + '\n', 'utf8');
if (process.env.OOLONG_TEST_FAIL === kind) process.exit(40);
'@
    foreach ($scriptName in @('build-search-client.mjs','build-workspace-mcp-client.mjs')) {
        Write-Utf8 (Join-Path $fixtureRepo ('scripts/' + $scriptName)) $builderScript
    }
    # Deliberately present a repository patch: installer must never copy it.
    Write-Utf8 (Join-Path $fixtureRepo 'profiles/arrays/cordis.patch.yml') 'BAD REPOSITORY OVERRIDE'
    $diagnostic = @'
import fs from 'node:fs';
import path from 'node:path';
const args = process.argv.slice(2);
const source = args.includes('--source');
const profile = args[1];
const log = row => fs.appendFileSync(process.env.OOLONG_TEST_LOG, JSON.stringify(row) + '\n', 'utf8');
if (!process.execArgv.includes('--expose-internals') || process.env.ELECTRON_RUN_AS_NODE !== '1' ||
    !args.includes('--activate') || !args[0].endsWith(path.join('resources','app.asar','dsh')) ||
    profile !== process.env.OOLONG_TEST_PROFILE) throw new Error('bad runtime diagnostic invocation');
const runCount = name => fs.existsSync(path.join(profile,name)) ? fs.readdirSync(path.join(profile,name)).length : 0;
log({kind:source?'source':'post',args,cwd:process.cwd(),manifestExists:fs.existsSync(path.join(profile,'package.json')),backupCount:runCount('oolong-backups'),artifactCount:runCount('oolong-artifacts')});
console.error('synthetic benign diagnostic stderr');
if ((source && process.env.OOLONG_TEST_FAIL === 'pre') || (!source && process.env.OOLONG_TEST_FAIL === 'post')) process.exit(41);
if (source && fs.existsSync(path.join(profile,'oolong-artifacts'))) throw new Error('preflight must precede artifact mutation in a new fixture');
'@
    # Idempotent second runs may already have artifacts: test invocation order via
    # the command log instead, without rejecting existing successful installs.
    $diagnostic = $diagnostic.Replace("if (source && fs.existsSync(path.join(profile,'oolong-artifacts'))) throw new Error('preflight must precede artifact mutation in a new fixture');", '')
    Write-Utf8 (Join-Path $fixtureRepo 'scripts/diagnose-runtime.mjs') $diagnostic
    $fakePnpm = @'
import fs from 'node:fs';
import path from 'node:path';
const args = process.argv.slice(2);
const bundles = JSON.parse(fs.readFileSync(process.env.OOLONG_TEST_CATALOG, 'utf8').replace(/^\uFEFF/, ''));
const repo = path.dirname(path.dirname(process.env.OOLONG_TEST_CATALOG));
const log = row => fs.appendFileSync(process.env.OOLONG_TEST_LOG, JSON.stringify(row) + '\n', 'utf8');
const backupDir = path.join(process.env.OOLONG_TEST_PROFILE, 'oolong-backups');
const backupCount = fs.existsSync(backupDir) ? fs.readdirSync(backupDir).length : 0;
log({kind:args[0],args,cwd:process.cwd(),electronMode:process.env.ELECTRON_RUN_AS_NODE || null,backupCount});
if (!backupCount) throw new Error('backup must precede pack/add');
if (args[0] === 'pack') {
  if (process.env.OOLONG_TEST_FAIL === 'pack') process.exit(42);
  if (process.env.OOLONG_TEST_NO_PACK) process.exit(0);
  const pkg = JSON.parse(fs.readFileSync('package.json','utf8'));
  const bundle = bundles.find(bundle => bundle.name === pkg.name);
  if (!bundle || path.resolve(repo, bundle.path) !== process.cwd()) throw new Error('pack must use catalogued source directory');
  const dest = args[args.indexOf('--pack-destination') + 1];
  fs.writeFileSync(path.join(dest,pkg.name.replace('@','').replace('/','-')+'-'+pkg.version+'.tgz'), JSON.stringify(pkg), 'utf8');
} else if (args[0] === 'add') {
  if (!args.includes('--ignore-scripts') || !args.includes('--save-prod')) throw new Error('unsafe add flags');
  const files = args.filter(a => a.endsWith('.tgz'));
  const selectedBundles = process.env.OOLONG_TEST_SELECTED ? bundles.filter(bundle => process.env.OOLONG_TEST_SELECTED.split(',').includes(bundle.name)) : bundles;
  if (files.length !== selectedBundles.length) throw new Error('one tarball per catalogued bundle must be added');
  const doc = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  for (const [i, file] of files.entries()) {
    const pkg = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (pkg.name !== selectedBundles[i].name) throw new Error('tarballs must follow catalog order');
    if (!doc.dsh.profile.bundles.includes(pkg.name)) throw new Error('catalogued bundle selection missing');
    doc.dependencies[pkg.name] = 'file:' + path.relative(process.cwd(),file).replaceAll('\\','/');
    fs.mkdirSync(path.join('node_modules',pkg.name), {recursive:true});
    fs.writeFileSync(path.join('node_modules',pkg.name,'package.json'), JSON.stringify(pkg));
  }
  if (process.env.OOLONG_TEST_FAIL === 'preserve') doc.unknown.nested = ['corrupted'];
  if (process.env.OOLONG_TEST_FAIL === 'dependency') doc.dependencies['@local/unrelated'] = 'CORRUPTED';
  if (process.env.OOLONG_TEST_FAIL === 'tarball') doc.dependencies[bundles[bundles.length - 1].name] = 'file:D:/stale-artifact.tgz';
  fs.writeFileSync('package.json', JSON.stringify(doc,null,2)+'\n','utf8');
  for (const file of ['pnpm-lock.yaml','node_modules/.modules.yaml','node_modules/.pnpm-workspace-state-v1.json','node_modules/.pnpm/lock.yaml']) fs.writeFileSync(file, 'modified by synthetic pnpm', 'utf8');
  if (process.env.OOLONG_TEST_FAIL === 'patch') fs.writeFileSync('cordis.patch.yml','UNAUTHORIZED CHANGE','utf8');
  if (process.env.OOLONG_TEST_FAIL === 'settings') fs.writeFileSync('workspace-mcp.settings.json','UNAUTHORIZED CHANGE','utf8');
  if (process.env.OOLONG_TEST_FAIL === 'add') process.exit(43);
} else throw new Error('unexpected pnpm command');
'@
    Write-Utf8 (Join-Path $deps 'pnpm/bin/pnpm.mjs') $fakePnpm

    $dir = New-Fixture 'whatif'
    $before = Profile-Snapshot $dir
    $beforeRoot = Profile-Snapshot $root
    Invoke-Fixture 'whatif' -Extra @('-WhatIf', '-Refresh')
    Assert ((Profile-Snapshot $root) -ceq $beforeRoot) 'WhatIf must leave fixture repository, runtime and profile unchanged'
    Assert ((Profile-Snapshot $dir) -ceq $before) 'WhatIf must leave every profile file unchanged'
    Assert (-not (Test-Path -LiteralPath $env:OOLONG_TEST_LOG)) 'WhatIf must execute no diagnostic or installer'
    Assert (-not (Test-Path -LiteralPath (Join-Path $dir 'oolong-backups'))) 'WhatIf must create no backup'
    Passed 'WhatIf zero writes and zero native commands'

    foreach ($invalid in @('.', '..', 'node_modules', 'NODE_MODULES', 'a/b', 'a\b', 'C:desktop', 'desktop.', ' desktop', 'desktop ', 'CON', 'nul.txt', 'a*', '', "a`n")) {
        Invoke-Fixture $invalid -Fail -Match 'Invalid profile'
    }
    Assert ((Profile-Snapshot $dir) -ceq $before) 'Invalid profiles must not affect the fixture'
    Passed 'Strict invalid/reserved/traversal profile rejection'

    $dir = New-Fixture 'missing-desktop'
    $before = Profile-Snapshot $dir
    $caught = $null
    try { & $fixtureBootstrap -Profile 'missing-desktop' -DesktopExecutable (Join-Path $root 'missing.exe') }
    catch { $caught = $_ }
    Assert ($null -ne $caught) 'Missing Electron must fail'
    Assert ((Profile-Snapshot $dir) -ceq $before) 'Missing Electron must not write a manifest'
    Assert (-not (Test-Path -LiteralPath $env:OOLONG_TEST_LOG)) 'Missing Electron must run nothing'
    Passed 'Missing desktop executable stops before writes'

    $dir = New-Fixture 'missing-node' -NoManifest
    $before = Profile-Snapshot $dir
    $nodeParent = Split-Path -Parent $fixtureNode
    $missingNodeHome = Join-Path $root 'no-node home'
    New-Item -ItemType Directory -Path (Join-Path $missingNodeHome 'profiles') -Force | Out-Null
    Copy-Item -LiteralPath $dir -Destination (Join-Path $missingNodeHome 'profiles/missing-node') -Recurse
    $env:DSH_HOME = $missingNodeHome
    Invoke-Fixture 'missing-node' -Fail -Match 'missing'
    $env:DSH_HOME = Join-Path $root 'synthetic home'
    Assert ((Profile-Snapshot (Join-Path $missingNodeHome 'profiles/missing-node')) -ceq $before) 'Missing Node must not create a new manifest'
    Passed 'Missing bundled Node stops without new manifest'

    $dir = New-Fixture 'no-bypass'
    $before = Profile-Snapshot $dir
    Invoke-Fixture 'no-bypass' -Extra @('-NoVerify') -Fail -Match 'mandatory'
    Invoke-Fixture 'no-bypass' -Extra @('-NoInstall') -Fail -Match 'no manifest'
    Invoke-Fixture 'no-bypass' -Extra @('-Pnpm', $fixtureNode) -Fail -Match 'Corepack'
    Assert ((Profile-Snapshot $dir) -ceq $before) 'Bypass flags must not write'
    Passed 'No unsafe bypass or Corepack override'

    $dir = New-Fixture 'pre-failure' -NoManifest
    $before = Profile-Snapshot $dir
    $env:OOLONG_TEST_FAIL = 'pre'
    $env:ELECTRON_RUN_AS_NODE = 'original-value'
    Invoke-Fixture 'pre-failure' -Fail -Match 'exit code 41'
    Assert ((Profile-Snapshot $dir) -ceq $before) 'Failed preflight must not write in target profile'
    Assert ($env:ELECTRON_RUN_AS_NODE -ceq 'original-value') 'Restore Electron environment even on preflight failure'
    Assert ((@(Commands).kind -join '|') -eq 'build-search|build-mcp|source') 'Selected builders precede failed preflight; pnpm never runs'
    Passed 'Real preflight invocation fails closed and restores env'
    [Environment]::SetEnvironmentVariable('ELECTRON_RUN_AS_NODE', $null, 'Process')

    foreach ($shape in @('[]', '["@official/one"]', '["@official/base","@local/unrelated","@local/dsh-ue-tools","@local/dsh-oolong-preset"]', '["@local/dsh-oolong-preset","@local/dsh-ue-tools","@local/dsh-search-index","@local/dsh-oolong-preset"]')) {
        $name = 'arrays-' + $passed
        $dir = New-Fixture $name -Bundles $shape
        $original = Read-Utf8 (Join-Path $dir 'package.json') | ConvertFrom-Json
        $patch = Read-Utf8 (Join-Path $dir 'cordis.patch.yml')
        $env:ELECTRON_RUN_AS_NODE = 'original-value'
        Invoke-Fixture $name -Extra @('-Refresh')
        $actual = Read-Utf8 (Join-Path $dir 'package.json') | ConvertFrom-Json
        Assert (($actual.unknown | ConvertTo-Json -Depth 32 -Compress) -ceq ($original.unknown | ConvertTo-Json -Depth 32 -Compress)) 'Preserve Unicode/unknown/empty/single/multiple/nested arrays and case-sensitive keys'
        $selected = @($actual.dsh.profile.bundles)
        $expected = @($original.dsh.profile.bundles)
        foreach ($bundle in $bundleNames) {
            if ($expected -notcontains $bundle) { $expected += $bundle }
        }
        Assert (($selected -join '|') -ceq ($expected -join '|')) 'Retain exact original bundle order and duplicates; append only missing catalogued bundles'
        Assert ($actual.dependencies.unrelated -eq '2.0.0' -and $actual.dependencies.'@local/unrelated' -eq '1.2.3') 'Other dependencies retained'
        Assert ($actual.devDependencies.'other-dev' -eq '3.4.5') 'Dev dependency retained'
        Assert ((Read-Utf8 (Join-Path $dir 'cordis.patch.yml')) -ceq $patch) 'Never replace user patch'
        Assert (Test-Path -LiteralPath (Join-Path $dir 'node_modules/.pnpm/unrelated/sentinel.txt')) 'Never remove virtual store'
        Assert (Test-Path -LiteralPath (Join-Path $dir 'node_modules/@local/unrelated/sentinel.txt')) 'Never remove all @local'
        $cmds = @(Commands)
        $sourceCommand = $cmds | Where-Object { $_.kind -eq 'source' } | Select-Object -First 1
        Assert ($sourceCommand.backupCount -eq 0 -and $sourceCommand.artifactCount -eq 0) 'Source preflight precedes profile backup/artifact writes'
        $expectedKinds = @('build-search', 'build-mcp', 'source') + @($bundles | ForEach-Object { 'pack' }) + @('add', 'post')
        Assert (($cmds.kind -join '|') -eq ($expectedKinds -join '|')) 'Correct source preflight/backup/pack/add/post order'
        $packs = @($cmds | Where-Object { $_.kind -eq 'pack' })
        Assert ($packs.Count -eq $bundles.Count) 'Exactly one pack for each catalogued bundle'
        $add = @($cmds | Where-Object { $_.kind -eq 'add' })[0]
        $addedTarballs = @($add.args | Where-Object { $_ -like '*.tgz' })
        Assert ($addedTarballs.Count -eq $bundles.Count) 'Add receives only the catalogued tarballs'
        Assert ($add.args -contains '--ignore-scripts' -and $add.args -contains '--save-prod') 'Add disables install scripts'
        for ($i = 0; $i -lt $bundles.Count; $i++) {
            Assert ($packs[$i].cwd -ceq (Join-Path $fixtureRepo $bundles[$i].path)) 'Pack order follows catalog paths'
            Assert ($packs[$i].backupCount -eq 1) 'Backup precedes every package pack'
            $bundleName = $bundles[$i].name
            $spec = $actual.dependencies.PSObject.Properties[$bundleName].Value
            $tarball = Read-Utf8 $addedTarballs[$i] | ConvertFrom-Json
            Assert ($tarball.name -ceq $bundleName) 'Packed/add tarball names follow catalog order'
            Assert ($spec.StartsWith('file:') -and $spec.EndsWith('.tgz')) 'Every catalogued dependency references a packed tgz'
            $resolvedSpec = [System.IO.Path]::GetFullPath((Join-Path $dir $spec.Substring(5)))
            Assert ($resolvedSpec -ceq $addedTarballs[$i]) 'Each dependency references its own freshly added tgz'
        }
        Assert ($env:ELECTRON_RUN_AS_NODE -ceq 'original-value') 'Restore prior Electron environment'
        $bytes = [System.IO.File]::ReadAllBytes((Join-Path $dir 'package.json'))
        Assert (-not ($bytes[0] -eq 239 -and $bytes[1] -eq 187 -and $bytes[2] -eq 191)) 'UTF8 output is BOM-free'
        $backups = @(Get-ChildItem -LiteralPath (Join-Path $dir 'oolong-backups') -Directory)
        Assert ($backups.Count -eq 1) 'Unique backup exists'
        Assert ((Read-Utf8 (Join-Path $backups[0].FullName 'workspace-mcp.settings.json')) -ceq (Read-Utf8 (Join-Path $dir 'workspace-mcp.settings.json'))) 'Machine-local MCP settings backed up without mutation'
        Assert ((Read-Utf8 (Join-Path $backups[0].FullName 'node_modules/.modules.yaml')) -ceq "original modules`n") 'Modules metadata backed up'
        Assert (Test-Path -LiteralPath (Join-Path $backups[0].FullName 'node_modules/.pnpm-workspace-state-v1.json')) 'Workspace metadata backed up'
        Assert (-not (Test-Path -LiteralPath (Join-Path $fixtureNode 'resources/app.asar/dsh'))) 'Synthetic test does not need ordinary PS to inspect asar'
        # Second execution preserves selections; paths MUST be fresh despite the
        # same 0.1.1 versions, preventing stale file-directory copies.
        $firstSpecs = @($bundleNames | ForEach-Object { $actual.dependencies.PSObject.Properties[$_].Value })
        Invoke-Fixture $name
        $second = Read-Utf8 (Join-Path $dir 'package.json') | ConvertFrom-Json
        Assert ((@($second.dsh.profile.bundles) -join '|') -ceq ($expected -join '|')) 'Repeated run is selection-idempotent'
        for ($i = 0; $i -lt $bundles.Count; $i++) {
            Assert ($second.dependencies.PSObject.Properties[$bundleNames[$i]].Value -cne $firstSpecs[$i]) 'Repeated run uses unique fresh artifacts for every catalogued bundle'
        }
        $secondCmds = @(Commands)
        Assert (($secondCmds.kind -join '|') -eq (($expectedKinds + $expectedKinds) -join '|')) 'Repeated install keeps catalogued command order'
        Assert (@(Get-ChildItem -LiteralPath (Join-Path $dir 'oolong-artifacts') -Recurse -Filter '*.tgz' -File).Count -eq (2 * $bundles.Count)) 'Keep both runs of artifacts rather than deleting referenced dependencies'
        Passed "Array shape $shape and repeated install"
    }

    $reordered = @($bundles)
    [array]::Reverse($reordered)
    try {
        Write-Utf8 $fixtureCatalog ($reordered | ConvertTo-Json -Depth 8)
        $dir = New-Fixture 'catalog-order' -Bundles '[]'
        Invoke-Fixture 'catalog-order'
        $doc = Read-Utf8 (Join-Path $dir 'package.json') | ConvertFrom-Json
        $reorderedNames = @($reordered | ForEach-Object { $_.name })
        Assert ((@($doc.dsh.profile.bundles) -join '|') -ceq ($reorderedNames -join '|')) 'Manifest helper reads selection order from the same catalog file'
        $packs = @(Commands | Where-Object { $_.kind -eq 'pack' })
        for ($i = 0; $i -lt $reordered.Count; $i++) {
            Assert ($packs[$i].cwd -ceq (Join-Path $fixtureRepo $reordered[$i].path)) 'Installer pack order also reads the same catalog'
        }
        Passed 'Shared catalog drives four-package selection and pack order'
    }
    finally { Copy-Item -LiteralPath $bundleCatalogPath -Destination $fixtureCatalog -Force }

    foreach ($badCatalog in @('[]', '{}', '[{"name":"@local/dsh-search-index","path":"bundles/search-index"},{"name":"@local/dsh-search-index","path":"bundles/ue-tools"}]', '[{"name":"@local/dsh-escape","path":"../outside"}]', '[{"name":"@local/dsh-incomplete"}]', '{not-json')) {
        $name = 'invalid-catalog-' + $passed
        $dir = New-Fixture $name
        $before = Profile-Snapshot $dir
        try {
            Write-Utf8 $fixtureCatalog $badCatalog
            Invoke-Fixture $name -Fail
            Assert ((Profile-Snapshot $dir) -ceq $before) 'Invalid bundle catalog must stop before profile writes'
            Assert (@(Commands).Count -eq 0) 'Invalid bundle catalog must run no diagnostic or installer'
            Passed 'Invalid/empty/duplicate/escaping bundle catalog fails closed'
        }
        finally { Copy-Item -LiteralPath $bundleCatalogPath -Destination $fixtureCatalog -Force }
    }

    $dir = New-Fixture 'missing-source'
    $before = Profile-Snapshot $dir
    try {
        $missingCatalog = Read-Utf8 $fixtureCatalog | ConvertFrom-Json
        $missingBundles = @($missingCatalog)
        $missingBundles[-1].path = 'bundles/not-present'
        Write-Utf8 $fixtureCatalog ($missingBundles | ConvertTo-Json -Depth 8)
        Invoke-Fixture 'missing-source' -Fail -Match 'Missing source bundle'
        Assert ((Profile-Snapshot $dir) -ceq $before) 'Missing fourth source bundle must stop before profile writes'
        Assert (@(Commands).Count -eq 0) 'Missing source bundle must run no diagnostic or installer'
        Passed 'Fourth source bundle is mandatory before any native command'
    }
    finally { Copy-Item -LiteralPath $bundleCatalogPath -Destination $fixtureCatalog -Force }

    $dir = New-Fixture 'arrays'
    $patch = Read-Utf8 (Join-Path $dir 'cordis.patch.yml')
    Invoke-Fixture 'arrays'
    Assert ((Read-Utf8 (Join-Path $dir 'cordis.patch.yml')) -ceq $patch) 'Repository overrides must never replace user patch'
    Passed 'Repository profile overrides ignored'

    $dir = New-Fixture 'new-manifest' -NoManifest
    Invoke-Fixture 'new-manifest'
    $cmds = @(Commands)
    $sourceCommand = $cmds | Where-Object { $_.kind -eq 'source' } | Select-Object -First 1
    Assert (-not $sourceCommand.manifestExists -and $cmds[-1].manifestExists) 'Source preflight succeeds before creating new manifest'
    $doc = Read-Utf8 (Join-Path $dir 'package.json') | ConvertFrom-Json
    Assert ((@($doc.dsh.profile.bundles) -join '|') -ceq ($bundleNames -join '|')) 'New manifest contains precisely all catalogued selections in order'
    Passed 'Source preflight before first manifest creation'

    foreach ($failure in @('pack', 'add', 'post', 'preserve', 'dependency', 'tarball', 'patch', 'settings')) {
        $dir = New-Fixture ('fail-' + $failure)
        $paths = @('package.json','cordis.patch.yml','cordis.yml','workspace-mcp.settings.json','pnpm-lock.yaml','node_modules/.modules.yaml','node_modules/.pnpm-workspace-state-v1.json','node_modules/.pnpm/lock.yaml')
        $hashes = @{}
        foreach ($file in $paths) { $hashes[$file] = (Get-FileHash -LiteralPath (Join-Path $dir $file) -Algorithm SHA256).Hash }
        $env:OOLONG_TEST_FAIL = $failure
        Invoke-Fixture ('fail-' + $failure) -Fail
        foreach ($file in $paths) { Assert ((Get-FileHash -LiteralPath (Join-Path $dir $file) -Algorithm SHA256).Hash -ceq $hashes[$file]) "Restore exact original bytes for $file after $failure failure" }
        Assert (Test-Path -LiteralPath (Join-Path $dir 'node_modules/.pnpm/unrelated/sentinel.txt')) 'No global deletion on failure'
        if ($failure -ne 'pack') {
            Assert (Test-Path -LiteralPath (Join-Path $dir 'node_modules/@local/dsh-search-index/package.json')) 'Test documents package tree is NOT guaranteed rolled back'
        }
        Passed "Failure $failure preserves/restores manifest, patch, locks, metadata"
    }

    $dir = New-Fixture 'absent-rollback' -NoManifest
    $env:OOLONG_TEST_FAIL = 'add'
    Invoke-Fixture 'absent-rollback' -Fail
    Assert (-not (Test-Path -LiteralPath (Join-Path $dir 'package.json'))) 'Rollback restores original manifest absence'
    Passed 'Failed installation restores absent manifest'

    $dir = New-Fixture 'no-tarball'
    $beforeManifest = Read-Utf8 (Join-Path $dir 'package.json')
    $env:OOLONG_TEST_NO_PACK = '1'
    Invoke-Fixture 'no-tarball' -Fail -Match 'exactly one'
    Assert ((Read-Utf8 (Join-Path $dir 'package.json')) -ceq $beforeManifest) 'Missing tarball must not write manifest'
    Assert (@(Commands | Where-Object { $_.kind -eq 'add' }).Count -eq 0) 'Missing tarball must not call add'
    Passed 'No silent pack success without artifacts'

    $outside = Join-Path $root 'outside-profile'
    New-Item -ItemType Directory -Path $outside | Out-Null
    $junction = Join-Path $profiles 'junction'
    New-Item -ItemType Junction -Path $junction -Target $outside | Out-Null
    Invoke-Fixture 'junction' -Fail -Match 'reparse'
    Assert (@(Get-ChildItem -LiteralPath $outside -Force).Count -eq 0) 'Reject junction target before writes'
    # Remove only the verified junction itself, never recurse into its target.
    $junctionItem = Get-Item -LiteralPath $junction -Force
    Assert ($junctionItem.FullName -eq [System.IO.Path]::GetFullPath($junction)) 'Verify exact junction cleanup target'
    $junctionItem.Delete()
    Passed 'Canonical profile containment rejects reparse points'

    $dir = New-Fixture 'artifact-junction'
    $artifactJunction = Join-Path $dir 'oolong-artifacts'
    New-Item -ItemType Junction -Path $artifactJunction -Target $outside | Out-Null
    Invoke-Fixture 'artifact-junction' -Fail -Match 'reparse'
    Assert (@(Get-ChildItem -LiteralPath $outside -Force).Count -eq 0) 'Artifact junction must not redirect writes'
    $junctionItem = Get-Item -LiteralPath $artifactJunction -Force
    Assert ($junctionItem.FullName -eq [System.IO.Path]::GetFullPath($artifactJunction)) 'Verify exact artifact junction cleanup target'
    $junctionItem.Delete()
    Passed 'Artifact/backup/manifest ancestors cannot escape the canonical profile'

    foreach ($badJson in @('{"dependencies":null}', '{"dsh":{"profile":{"bundles":"not-an-array"}}}', '[]', '{not-json')) {
        $name = 'invalid-json-' + $passed
        $dir = New-Fixture $name
        Write-Utf8 (Join-Path $dir 'package.json') $badJson
        $before = Profile-Snapshot $dir
        Invoke-Fixture $name -Fail
        Assert ((Profile-Snapshot $dir) -ceq $before) 'Invalid JSON/shape must stop before profile backup or mutation'
        Assert (@(Commands | Where-Object { $_.kind -eq 'pack' -or $_.kind -eq 'add' }).Count -eq 0) 'Invalid JSON must run no installer'
        Passed 'Invalid manifest shape fails closed'
    }

    # A missing source belonging to parallel work must not block an explicitly
    # selected update or cause its existing dependency to be replaced.
    $dir = New-Fixture 'selected-update'
    $before = Read-Utf8 (Join-Path $dir 'package.json') | ConvertFrom-Json
    $selectedNames = @('@local/dsh-search-index', '@local/dsh-oolong-preset')
    $env:OOLONG_TEST_SELECTED = $selectedNames -join ','
    # Simulate unfinished parallel work by removing ONLY this scenario's bundle
    # copy from the temporary repository; the shared catalog stays intact.
    $unfinished = [System.IO.Path]::GetFullPath((Join-Path $fixtureRepo 'bundles/ue-tools'))
    Assert ($unfinished -eq ($fixtureRepo + '\bundles\ue-tools')) 'Verify exact temporary unfinished bundle target'
    $stashed = Join-Path $root 'stashed-ue-tools'
    Move-Item -LiteralPath $unfinished -Destination $stashed
    try {
        Invoke-Fixture 'selected-update' -Selected $selectedNames
        $after = Read-Utf8 (Join-Path $dir 'package.json') | ConvertFrom-Json
        Assert ($after.dependencies.'@local/dsh-ue-tools' -ceq $before.dependencies.'@local/dsh-ue-tools') 'Unfinished unselected bundle must not change'
        $commands = @(Commands)
        Assert (@($commands | Where-Object { $_.kind -eq 'pack' }).Count -eq 2) 'Only selected bundles must be packed'
        Assert (@($commands | Where-Object { $_.kind -eq 'build-search' }).Count -eq 1 -and @($commands | Where-Object { $_.kind -eq 'build-mcp' }).Count -eq 0) 'Selected search update must not build the unselected workspace MCP client'
        $pre = $commands | Where-Object { $_.kind -eq 'source' } | Select-Object -First 1
        Assert ($pre.args -ccontains '--source-packages=@local/dsh-search-index,@local/dsh-oolong-preset') 'Preflight must use exactly the selected source snapshots'
        Assert ($after.dsh.profile.bundles -cnotcontains '@local/dsh-ue-tools') 'Unselected bundle must not be enabled'
    }
    finally { Move-Item -LiteralPath $stashed -Destination $unfinished }
    Passed 'Selective update preserves unrelated dependencies and unfinished parallel catalog entries'

    $dir = New-Fixture 'workspace-mcp-only' -Bundles '["@local/dsh-search-index","@local/dsh-ue-tools","@local/dsh-oolong-preset"]'
    $before = Read-Utf8 (Join-Path $dir 'package.json') | ConvertFrom-Json
    $settingsBefore = Read-Utf8 (Join-Path $dir 'workspace-mcp.settings.json')
    $env:OOLONG_TEST_SELECTED = '@local/dsh-workspace-mcp'
    $env:OOLONG_TEST_FAIL = 'build-search'
    Invoke-Fixture 'workspace-mcp-only' -Selected @('@local/dsh-workspace-mcp')
    $after = Read-Utf8 (Join-Path $dir 'package.json') | ConvertFrom-Json
    Assert ($after.dependencies.'@local/dsh-ue-tools' -ceq $before.dependencies.'@local/dsh-ue-tools' -and $after.dependencies.'@local/dsh-oolong-preset' -ceq $before.dependencies.'@local/dsh-oolong-preset') 'Workspace MCP-only update preserves installed UE dependency specs'
    Assert ((@($after.dsh.profile.bundles) -join '|') -ceq ((@($before.dsh.profile.bundles) + @('@local/dsh-workspace-mcp')) -join '|')) 'Workspace MCP appends without changing the three existing bundle declarations'
    Assert ((Read-Utf8 (Join-Path $dir 'workspace-mcp.settings.json')) -ceq $settingsBefore) 'Workspace MCP-only update preserves owner settings bytes'
    $commands = @(Commands)
    Assert (($commands.kind -join '|') -ceq 'build-mcp|source|pack|add|post') 'Workspace MCP-only selection never invokes search builder or packs the three old bundles'
    foreach ($phase in @('source','post')) {
        $diagnosis = $commands | Where-Object { $_.kind -eq $phase } | Select-Object -First 1
        Assert ($diagnosis.args -ccontains '--selected-packages=@local/dsh-workspace-mcp') 'Both real runtime phases require exactly the selected package'
    }
    Assert (($commands | Where-Object { $_.kind -eq 'source' } | Select-Object -First 1).args -ccontains '--source-packages=@local/dsh-workspace-mcp') 'Only workspace MCP source is injected in narrow preflight'
    Passed 'Workspace MCP-only selected builder, pack, activation and configuration preservation'

    $dir = New-Fixture 'mcp-builder-failure'
    $before = Profile-Snapshot $dir
    $env:OOLONG_TEST_SELECTED = '@local/dsh-workspace-mcp'
    $env:OOLONG_TEST_FAIL = 'build-mcp'
    Invoke-Fixture 'mcp-builder-failure' -Selected @('@local/dsh-workspace-mcp') -Fail -Match 'exit code 40'
    Assert ((Profile-Snapshot $dir) -ceq $before) 'Selected builder failure stops before any profile writes'
    Assert ((@(Commands).kind -join '|') -ceq 'build-mcp') 'Selected builder failure runs no diagnostic, pack or add'
    Passed 'Workspace MCP builder failure fails closed before preflight and installation'

    $dir = New-Fixture 'bad-selection'
    $beforeSelection = Profile-Snapshot $dir
    Invoke-Fixture 'bad-selection' -Selected @('@local/dsh-unknown') -Fail -Match 'Unknown selected'
    Invoke-Fixture 'bad-selection' -Selected @('@local/dsh-search-index','@local/dsh-search-index') -Fail -Match 'unique'
    Assert ((Profile-Snapshot $dir) -ceq $beforeSelection) 'Invalid selections must not write files'
    Passed 'Invalid or duplicate bundle selections fail before writes'

    Write-Host "All $passed synthetic bootstrap safety tests passed (PowerShell $($PSVersionTable.PSVersion)); no real installation was executed." -ForegroundColor Cyan
}
finally {
    [Environment]::SetEnvironmentVariable('DSH_HOME', $oldHome, 'Process')
    [Environment]::SetEnvironmentVariable('ELECTRON_RUN_AS_NODE', $oldMode, 'Process')
    foreach ($key in $testVariables) { [Environment]::SetEnvironmentVariable($key, $oldVariables[$key], 'Process') }
    if (Test-Path -LiteralPath $root -PathType Container) {
        $resolved = [System.IO.Path]::GetFullPath($root)
        $parent = [System.IO.Path]::GetFullPath([System.IO.Path]::GetTempPath()).TrimEnd('\')
        if ((Split-Path -Parent $resolved) -eq $parent -and (Split-Path -Leaf $resolved) -match '^oolong-bootstrap-tests-[a-f0-9]{32}$') {
            Remove-Item -LiteralPath $resolved -Recurse -Force
        }
        else { throw "Refusing unexpected fixture cleanup path: $resolved" }
    }
}
