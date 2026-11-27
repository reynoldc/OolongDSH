<#
.SYNOPSIS
    PS5.1 synthetic tests for stopped-Desktop workspace-MCP completion.
.DESCRIPTION
    Copies only the wrapper to a private temporary repository and uses a mock
    bootstrap/migration/diagnostic plus a COPY of Node as its executable. Does not
    run the real Desktop, bootstrap, migration, profile, installer, or GUI.
.EXAMPLE
    powershell.exe -NoProfile -File .\tests\workspace-mcp-install.tests.ps1
#>
[CmdletBinding()]
param([string]$TestNode)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$repoRoot = Split-Path -Parent $PSScriptRoot
$source = Join-Path $repoRoot 'scripts/complete-workspace-mcp-install.ps1'
$utf8 = New-Object System.Text.UTF8Encoding($false, $true)
$tokens = $null; $parseErrors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($source, [ref]$tokens, [ref]$parseErrors)
if (@($parseErrors).Count) { throw ($parseErrors | Out-String) }
[System.Management.Automation.Language.Parser]::ParseFile($PSCommandPath, [ref]$tokens, [ref]$parseErrors) | Out-Null
if (@($parseErrors).Count) { throw ($parseErrors | Out-String) }
if (-not $TestNode) {
    $configuredHome = $env:DSH_HOME
    if ([string]::IsNullOrWhiteSpace($configuredHome)) { $configuredHome = Join-Path $HOME '.dsh' }
    $TestNode = Join-Path $configuredHome 'dsh-runtimes/dsh-primary-runtime/dependencies/node/bin/node.exe'
}
if (-not (Test-Path -LiteralPath $TestNode -PathType Leaf)) { throw 'Supply -TestNode: only copied Node and synthetic fixtures will execute.' }
$root = Join-Path ([System.IO.Path]::GetTempPath()) ('oolong-workspace-install-tests-' + [guid]::NewGuid().ToString('N'))
$variables = @('DSH_HOME', 'ELECTRON_RUN_AS_NODE', 'npm_config_offline', 'WI_LOG', 'WI_FAIL', 'WI_PROFILE', 'WI_ALREADY', 'WI_DRIFT', 'WI_SECRET')
$saved = @{}
foreach ($key in $variables) { $saved[$key] = [Environment]::GetEnvironmentVariable($key, 'Process') }
$passed = 0
$testState = @{guardCount=0; processFixture=@(); processFailure=$false; blockAfter=0}
function Assert {
    param([bool]$Condition, [string]$Message)
    if (-not $Condition) { throw "ASSERTION FAILED: $Message" }
}
function Write-Utf8 {
    param([string]$Path, [string]$Text)
    New-Item -ItemType Directory -Path (Split-Path -Parent $Path) -Force | Out-Null
    [System.IO.File]::WriteAllText($Path, $Text, $utf8)
}
function Read-Utf8 {
    param([string]$Path)
    return [System.IO.File]::ReadAllText($Path, $utf8)
}
function Snapshot {
    param([string]$Directory)
    return (@(Get-ChildItem -LiteralPath $Directory -Recurse -Force | Sort-Object FullName | ForEach-Object {
        $value = 'dir'
        if (-not $_.PSIsContainer) { $value = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash }
        $_.FullName.Substring($Directory.Length) + ':' + $value
    }) -join "`n")
}
# Local command mock: no CIM access to the running Desktop is needed by tests.
function Get-CimInstance {
    [CmdletBinding()]
    param([string]$ClassName)
    Assert ($ClassName -ceq 'Win32_Process') 'only process enumeration is requested'
    $testState.guardCount++
    if ($testState.processFailure) { throw 'synthetic CIM access denied' }
    if ($testState.blockAfter -gt 0 -and $testState.guardCount -ge $testState.blockAfter) {
        return [pscustomobject]@{ProcessId=81234; ParentProcessId=1; Name='DeepSeek Harness.exe'; ExecutablePath=$desktop; CommandLine='--type=renderer'}
    }
    return $testState.processFixture
}
function New-Fixture {
    param([string]$Name)
    $env:DSH_HOME = Join-Path $root ($Name + ' synthetic home')
    $dir = Join-Path $env:DSH_HOME 'profiles/desktop'
    Write-Utf8 (Join-Path $dir 'package.json') '{"dependencies":{"@local/unrelated":"1.2.3"}}'
    Write-Utf8 (Join-Path $dir 'cordis.patch.yml') "# private synthetic patch`n- id: mcp-ph-editor-portal`n  disabled: false`n"
    Write-Utf8 (Join-Path $dir 'workspace-mcp.settings.json') '{"version":1,"bindings":[],"env":{"SECRET":"synthetic-do-not-read-89341"}}'
    Write-Utf8 (Join-Path $dir '.env') 'SECRET=synthetic-do-not-read-89341'
    $deps = Join-Path $env:DSH_HOME 'dsh-runtimes/dsh-primary-runtime/dependencies'
    Write-Utf8 (Join-Path $deps 'node/bin/node.exe') 'required but never used by mock bootstrap'
    Write-Utf8 (Join-Path $deps 'pnpm/bin/pnpm.mjs') 'required but never used by mock bootstrap'
    $env:WI_LOG = Join-Path $env:DSH_HOME 'commands.jsonl'
    $env:WI_PROFILE = $dir
    $env:WI_FAIL = ''; $env:WI_ALREADY = ''; $env:WI_DRIFT = ''; $env:WI_SECRET = 'synthetic-do-not-read-89341'
    $testState.guardCount = 0; $testState.processFixture = @(); $testState.processFailure = $false; $testState.blockAfter = 0
    return $dir
}
function Invoke-Fixture {
    param([switch]$Fail, [string]$Match, [hashtable]$Extra = @{})
    $parameters = @{DesktopExecutable=$desktop}
    foreach ($key in $Extra.Keys) { $parameters[$key]=$Extra[$key] }
    $caught = $null
    try { & $fixtureScript @parameters }
    catch { $caught = $_ }
    if ($Fail) {
        Assert ($null -ne $caught) 'expected failure'
        if ($Match) { Assert ($caught.Exception.Message -match $Match) "Expected $Match; got $($caught.Exception.Message)" }
    } elseif ($null -ne $caught) { throw $caught }
}
function Commands {
    if (-not (Test-Path -LiteralPath $env:WI_LOG)) { return @() }
    return @(Get-Content -LiteralPath $env:WI_LOG -Encoding UTF8 | ForEach-Object { $_ | ConvertFrom-Json })
}
function Passed {
    param([string]$Name)
    $script:passed++
    Write-Host "PASS $Name" -ForegroundColor Green
}
try {
    New-Item -ItemType Directory -Path $root | Out-Null
    $fixtureRepo = Join-Path $root 'fixture repo with spaces'
    $fixtureScript = Join-Path $fixtureRepo 'scripts/complete-workspace-mcp-install.ps1'
    New-Item -ItemType Directory -Path (Split-Path -Parent $fixtureScript) -Force | Out-Null
    Copy-Item -LiteralPath $source -Destination $fixtureScript
    $desktop = Join-Path $root 'synthetic Desktop install/DeepSeek Harness.exe'
    New-Item -ItemType Directory -Path (Split-Path -Parent $desktop) -Force | Out-Null
    Copy-Item -LiteralPath $TestNode -Destination $desktop
    $bootstrapMock = @'
[CmdletBinding(SupportsShouldProcess=$true)]
param([string]$Profile,[string]$DesktopExecutable,[string[]]$SelectedBundles)
$ErrorActionPreference='Stop'
if ($Profile -cne 'desktop' -or $SelectedBundles.Count -ne 1 -or $SelectedBundles[0] -cne '@local/dsh-workspace-mcp') { throw 'wrong bootstrap selection' }
$row = @{kind='bootstrap'; profile=$Profile; selected=@($SelectedBundles); offline=$env:npm_config_offline}
Add-Content -LiteralPath $env:WI_LOG -Value (ConvertTo-Json -InputObject $row -Compress) -Encoding UTF8
if ($env:WI_FAIL -eq 'bootstrap') { throw 'synthetic bootstrap failed' }
$backup = Join-Path $env:WI_PROFILE ('oolong-backups/bootstrap-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $backup -Force | Out-Null
[System.IO.File]::WriteAllText((Join-Path $backup 'snapshot.json'), '{}')
[System.IO.File]::WriteAllText((Join-Path $env:WI_PROFILE 'installed-marker'), '@local/dsh-workspace-mcp')
'@
    Write-Utf8 (Join-Path $fixtureRepo 'bootstrap.ps1') $bootstrapMock
    $migrationMock = @'
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
const args=process.argv.slice(2);
const get=flag=>args[args.indexOf(flag)+1];
const profile=get('--profile'), patch=path.join(profile,'cordis.patch.yml');
const kind=args.includes('--prepare')?'prepare':args.includes('--apply')?'apply':'dry-run';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
if (!process.execArgv.includes('--expose-internals') || process.env.ELECTRON_RUN_AS_NODE!=='1' || profile!==process.env.WI_PROFILE || !get('--runtime').endsWith(path.join('resources','app.asar','dsh'))) throw new Error('bad Electron arguments');
const command=get('--legacy-command'), cwd=get('--legacy-cwd');
if (!/^E:[\\/]/i.test(cwd) || command!==path.win32.join(cwd,'Plugins/PHEditorPortal/Tools/StartPHEditorPortalMCP.bat')) throw new Error('wrong exact legacy defaults/override');
const backupCount=fs.existsSync(path.join(profile,'oolong-backups'))?fs.readdirSync(path.join(profile,'oolong-backups')).length:0;
fs.appendFileSync(process.env.WI_LOG,JSON.stringify({kind,args,backupCount})+'\n');
if (process.env.WI_FAIL===kind || process.env.WI_FAIL==='final' && kind==='dry-run' && fs.readFileSync(patch,'utf8').includes('disabled: true')) process.exit(47);
if (process.env.WI_FAIL==='json' && kind==='prepare') { console.log('bad json'); process.exit(0); }
if (kind!=='dry-run' && (!args.includes('--allow-active-profile') || !backupCount)) throw new Error('write without opt-in/bootstrap backup');
if (kind==='prepare') {
 const dir=get('--backup'); if (fs.existsSync(dir)) throw new Error('backup reused');
 fs.mkdirSync(path.join(dir,'files'),{recursive:true}); fs.copyFileSync(patch,path.join(dir,'files/cordis.patch.yml'));
 fs.writeFileSync(path.join(dir,'snapshot.json'),JSON.stringify({beforeHash:hash(fs.readFileSync(patch))}));
 if (process.env.WI_DRIFT) fs.appendFileSync(patch,'# drift\n');
}
if (kind==='apply') {
 const saved=JSON.parse(fs.readFileSync(path.join(get('--backup'),'snapshot.json'),'utf8'));
 if (get('--expected-before')!==saved.beforeHash || get('--expected-before')!==hash(fs.readFileSync(patch))) throw new Error('wrong expected-before/hash sequence');
 fs.writeFileSync(patch,fs.readFileSync(patch,'utf8').replace('disabled: false','disabled: true'));
 if (process.env.WI_FAIL==='apply-after-change') process.exit(49);
}
const disabled=fs.readFileSync(patch,'utf8').includes('disabled: true');
const result={mode:kind==='prepare'?'prepared':kind==='apply'?'applied':'dry-run',migration:'disable-only',legacy:disabled?'already-disabled':'exact-match',binding:'not-created-use-owner-rpc',connection:'not-attempted',otherProfileFiles:'preserved'};
if (process.env.WI_FAIL==='wrong-status' && kind==='dry-run' && disabled) result.legacy='exact-match';
console.log(JSON.stringify(result));
'@
    Write-Utf8 (Join-Path $fixtureRepo 'scripts/migrate-workspace-mcp.mjs') $migrationMock
    $diagnosticMock = @'
import fs from 'node:fs';
import path from 'node:path';
const args=process.argv.slice(2);
if (!process.execArgv.includes('--expose-internals') || process.env.ELECTRON_RUN_AS_NODE!=='1' || args[1]!==process.env.WI_PROFILE || !args.includes('--activate') || !args.includes('--selected-packages=@local/dsh-workspace-mcp') || args.some(a=>a.startsWith('--source'))) throw new Error('bad final diagnostic');
if (!fs.readFileSync(path.join(args[1],'cordis.patch.yml'),'utf8').includes('disabled: true')) throw new Error('diagnostic must follow disable-only');
fs.appendFileSync(process.env.WI_LOG,JSON.stringify({kind:'diagnose',args})+'\n');
console.error('synthetic benign stderr');
if (process.env.WI_FAIL==='diagnose') process.exit(48);
console.log('isolated activation passed (synthetic)');
'@
    Write-Utf8 (Join-Path $fixtureRepo 'scripts/diagnose-runtime.mjs') $diagnosticMock

    Assert ($PSVersionTable.PSVersion.Major -ge 5) 'PS5.1 or newer host'
    Assert (-not (@($tokens | Where-Object { $_.Text -in @('??','?.','&&','||') }).Count)) 'no PS7-only operators in test'
    Passed 'script and tests parse on current PowerShell host'

    foreach ($type in @('main','renderer','host','unknown','node','cli','profile-writer','child')) {
        $dir = New-Fixture ('active-' + $type)
        $process = [pscustomobject]@{ProcessId=80001;ParentProcessId=1;Name='DeepSeek Harness.exe';ExecutablePath=$desktop.ToUpperInvariant();CommandLine='--type='+$type}
        switch ($type) {
            'unknown' { $process.ExecutablePath=$null }
            'node' { $process.Name='node.exe'; $process.ExecutablePath='C:\synthetic\node.exe'; $process.CommandLine='unrelated.js' }
            'cli' { $process.Name='cmd.exe'; $process.ExecutablePath='C:\Windows\System32\cmd.exe'; $process.CommandLine='cmd /c dsh.cmd web' }
            'profile-writer' { $process.Name='powershell.exe'; $process.ExecutablePath='C:\Windows\powershell.exe'; $process.CommandLine='edit "'+$dir+'"' }
            'child' { $testState.processFixture += [pscustomobject]@{ProcessId=80002;ParentProcessId=80001;Name='other-host.exe';ExecutablePath='C:\synthetic\host.exe';CommandLine='host'} }
        }
        $testState.processFixture += $process
        $before = Snapshot $env:DSH_HOME
        Invoke-Fixture -Fail -Match 'writer is running'
        Assert ((Snapshot $env:DSH_HOME) -ceq $before) "active $type zero writes"
        Assert (@(Commands).Count -eq 0) "active $type no native/bootstrap calls"
        Passed "active $type refused with zero writes"
    }
    $dir = New-Fixture 'cim-failure'; $testState.processFailure=$true
    $before=Snapshot $env:DSH_HOME
    Invoke-Fixture -Fail -Match 'Cannot inspect'
    Assert ((Snapshot $env:DSH_HOME) -ceq $before) 'CIM failure zero writes'
    Passed 'process inspection failure is fail-closed'

    $dir = New-Fixture 'whatif'; $before=Snapshot $root
    Invoke-Fixture -Extra @{WhatIf=$true}
    Assert ((Snapshot $root) -ceq $before) 'WhatIf zero writes across whole fixture'
    Assert (@(Commands).Count -eq 0) 'WhatIf no native/bootstrap commands'
    Passed 'WhatIf zero writes/native commands'

    $dir = New-Fixture 'invalid-profile'; $before=Snapshot $env:DSH_HOME
    Invoke-Fixture -Fail -Match 'Profile' -Extra @{Profile='other'}
    Assert ((Snapshot $env:DSH_HOME) -ceq $before) 'non-desktop profile refused'
    Passed 'only desktop profile allowed'
    foreach ($pair in @(@{LegacyCwd='D:\ProjectH';LegacyCommand='D:\ProjectH\Plugins\PHEditorPortal\Tools\StartPHEditorPortalMCP.bat'}, @{LegacyCwd='E:\ProjectH_MS';LegacyCommand='E:\other.bat'})) {
        $dir=New-Fixture ('bad-legacy-'+[guid]::NewGuid().ToString('N')); $before=Snapshot $env:DSH_HOME
        Invoke-Fixture -Fail -Match 'legacy' -Extra $pair
        Assert ((Snapshot $env:DSH_HOME) -ceq $before) 'bad legacy confirmation zero writes'
        Passed 'legacy shape rejected before any native mutation'
    }
    $dir=New-Fixture 'missing-pnpm'
    # Rename is not needed: remove only this exact verified synthetic file.
    $missing=Join-Path $env:DSH_HOME 'dsh-runtimes/dsh-primary-runtime/dependencies/pnpm/bin/pnpm.mjs'
    Assert ($missing.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) 'exact synthetic missing-pnpm target'
    Remove-Item -LiteralPath $missing
    $before=Snapshot $env:DSH_HOME
    Invoke-Fixture -Fail -Match 'missing'
    Assert ((Snapshot $env:DSH_HOME) -ceq $before) 'missing dependency no writes'
    Passed 'existing bundled Node/pnpm required'

    $dir=New-Fixture 'success'; $originalHash=(Get-FileHash -LiteralPath (Join-Path $dir 'cordis.patch.yml') -Algorithm SHA256).Hash.ToLowerInvariant()
    $settingsHash=(Get-FileHash -LiteralPath (Join-Path $dir 'workspace-mcp.settings.json') -Algorithm SHA256).Hash
    $env:ELECTRON_RUN_AS_NODE='previous-mode'; $env:npm_config_offline='previous-offline'
    Invoke-Fixture
    $commands=@(Commands)
    Assert (($commands.kind -join '|') -ceq 'dry-run|bootstrap|dry-run|prepare|apply|dry-run|diagnose') 'strict prepare/hash/apply/verify sequence'
    $boot=@($commands | Where-Object {$_.kind -ceq 'bootstrap'})[0]
    Assert (@($boot.selected).Count -eq 1 -and $boot.selected[0] -ceq '@local/dsh-workspace-mcp') 'only selected package'
    Assert ($boot.offline -ceq 'true') 'bootstrap must use offline pnpm'
    $apply=@($commands | Where-Object {$_.kind -ceq 'apply'})[0]
    Assert ($apply.args[([array]::IndexOf($apply.args,'--expected-before')+1)] -ceq $originalHash) 'actual patch SHA256 passed to apply'
    $receiptFiles=@(Get-ChildItem -LiteralPath (Join-Path $dir 'oolong-backups') -Recurse -Filter outcome.json -File)
    Assert ($receiptFiles.Count -eq 1) 'exactly one outcome in existing backup scope'
    $receipt=Read-Utf8 $receiptFiles[0].FullName | ConvertFrom-Json
    Assert ($receipt.status -ceq 'offline-complete-gui-live-pending' -and $receipt.gui -ceq 'pending-manual-reopen' -and $receipt.liveIdentity -ceq 'not-verified') 'no GUI/live acceptance claim'
    Assert ($receipt.beforeHash -ceq $originalHash -and @($receipt.bootstrapBackups).Count -eq 1 -and $receipt.migrationBackup) 'receipt records recovery paths/hash'
    Assert ((Read-Utf8 $receiptFiles[0].FullName) -notmatch 'synthetic-do-not-read|SECRET|previous-mode|previous-offline') 'receipt stores no env/settings secrets'
    Assert ((Get-FileHash -LiteralPath (Join-Path $dir 'workspace-mcp.settings.json') -Algorithm SHA256).Hash -ceq $settingsHash) 'settings/bindings untouched'
    Assert ($env:ELECTRON_RUN_AS_NODE -ceq 'previous-mode' -and $env:npm_config_offline -ceq 'previous-offline') 'scoped env restored'
    Assert ($testState.guardCount -ge 8) 'each mutation/activation/receipt phase guards stopped Desktop'
    Passed 'success exact package, prepare/hash/apply, no env/binding writes, private receipt pending GUI/live'

    $dir=New-Fixture 'override'
    Invoke-Fixture -Extra @{LegacyCwd='E:\User approved override';LegacyCommand='E:\User approved override\Plugins\PHEditorPortal\Tools\StartPHEditorPortalMCP.bat'}
    Passed 'explicit E-shaped override forwarded to real-tool-owned exact validation'

    $dir=New-Fixture 'already-disabled'
    Write-Utf8 (Join-Path $dir 'cordis.patch.yml') "- id: mcp-ph-editor-portal`n  disabled: true`n"
    Invoke-Fixture
    Assert (((@(Commands)).kind -join '|') -ceq 'dry-run|bootstrap|dry-run|dry-run|diagnose') 'already-disabled never prepare/apply'
    $receiptFiles=@(Get-ChildItem -LiteralPath (Join-Path $dir 'oolong-backups') -Recurse -Filter outcome.json -File)
    $receipt=Read-Utf8 $receiptFiles[0].FullName | ConvertFrom-Json
    Assert ($null -eq $receipt.migrationBackup -and $receipt.beforeHash -ceq $receipt.afterHash) 'already-disabled receipt uses new bootstrap backup'
    Passed 'already-disabled rerun safely skips migration write'

    foreach ($failure in @('dry-run','bootstrap','prepare','json','apply','apply-after-change','final','wrong-status','diagnose')) {
        $dir=New-Fixture ('fail-'+$failure); $env:WI_FAIL=$failure
        Invoke-Fixture -Fail
        $kinds=(@(Commands)).kind -join '|'
        $expected=switch ($failure) {
            'dry-run' {'dry-run'}
            'bootstrap' {'dry-run|bootstrap'}
            'prepare' {'dry-run|bootstrap|dry-run|prepare'}
            'json' {'dry-run|bootstrap|dry-run|prepare'}
            'apply' {'dry-run|bootstrap|dry-run|prepare|apply'}
            'apply-after-change' {'dry-run|bootstrap|dry-run|prepare|apply'}
            'final' {'dry-run|bootstrap|dry-run|prepare|apply|dry-run'}
            'wrong-status' {'dry-run|bootstrap|dry-run|prepare|apply|dry-run'}
            'diagnose' {'dry-run|bootstrap|dry-run|prepare|apply|dry-run|diagnose'}
        }
        Assert ($kinds -ceq $expected) "failure $failure stops following phases/no retry"
        Assert (@(Get-ChildItem -LiteralPath $dir -Recurse -Filter outcome.json -File).Count -eq 0) 'no misleading success receipt after failure'
        if ($failure -in @('apply-after-change','final','wrong-status','diagnose')) { Assert ((Read-Utf8 (Join-Path $dir 'cordis.patch.yml')).Contains('disabled: true')) 'no automatic patch rollback after applied failure' }
        Passed "phase $failure failure stops without retry/restart/success receipt"
    }
    $dir=New-Fixture 'hash-drift'; $env:WI_DRIFT='1'
    Invoke-Fixture -Fail -Match 'before-hash drift'
    Assert (((@(Commands)).kind -join '|') -ceq 'dry-run|bootstrap|dry-run|prepare') 'hash drift no apply'
    Passed 'prepare beforehash drift blocks apply'

    foreach ($when in @(3,4,5,6,8,9)) {
        $dir=New-Fixture ('reopened-'+$when); $testState.blockAfter=$when
        Invoke-Fixture -Fail -Match 'writer is running'
        $kinds=(@(Commands)).kind -join '|'
        $expected=switch ($when) {3 {'dry-run'};4 {'dry-run|bootstrap'};5 {'dry-run|bootstrap|dry-run'};6 {'dry-run|bootstrap|dry-run|prepare'};8 {'dry-run|bootstrap|dry-run|prepare|apply|dry-run'};9 {'dry-run|bootstrap|dry-run|prepare|apply|dry-run|diagnose'}}
        Assert ($kinds -ceq $expected) 'reopening blocked at next mutation/activation/receipt guard'
        Assert (@(Get-ChildItem -LiteralPath $dir -Recurse -Filter outcome.json -File).Count -eq 0) 'no success if Desktop reopened'
        Passed "Desktop reopened guard $when stops next phase"
    }
    # AST proof: wrapper has no executable start/stop/kill/recovery/content-reader
    # commands and only reads the explicitly allowlisted process env variables.
    $commandsAst=@($ast.FindAll({param($node) $node -is [System.Management.Automation.Language.CommandAst]}, $true))
    $commandNames=@($commandsAst | ForEach-Object {$_.GetCommandName()})
    Assert (-not (@($commandNames | Where-Object {$_ -match '^(Start-Process|Stop-Process|Restart-|Get-Content|Set-Content|Copy-Item|Remove-Item|Invoke-Expression)'}).Count)) 'no restart/kill/content reads/wrapper rollback commands'
    $sourceText=Read-Utf8 $source
    Assert ($sourceText -notmatch '--recover|ReadAllText|ReadAllBytes|Get-ChildItem[^\r\n]*Env:') 'no recovery or secret-content enumeration'
    $environmentReads=@($ast.FindAll({param($node) $node -is [System.Management.Automation.Language.InvokeMemberExpressionAst] -and $node.Member.Value -eq 'GetEnvironmentVariable'}, $true))
    foreach ($call in $environmentReads) { Assert ($call.Arguments[0].Value -in @('ELECTRON_RUN_AS_NODE','npm_config_offline')) 'only scoped execution env read' }
    Assert ($sourceText -notmatch '\$env:(?!DSH_HOME\b|LOCALAPPDATA\b|ELECTRON_RUN_AS_NODE\b|npm_config_offline\b)') 'no secret env access'
    Passed 'AST proves no app restart/kill/recovery or secret-content reads'
    Write-Host "All $passed workspace-MCP install safety tests passed (synthetic only; no active profile installation/migration)." -ForegroundColor Green
}
finally {
    foreach ($key in $variables) { [Environment]::SetEnvironmentVariable($key, $saved[$key], 'Process') }
    if (Test-Path -LiteralPath $root -PathType Container) {
        $resolved=[System.IO.Path]::GetFullPath($root)
        $expected=[System.IO.Path]::GetFullPath((Join-Path ([System.IO.Path]::GetTempPath()) (Split-Path -Leaf $root)))
        if ($resolved -eq $expected -and (Split-Path -Leaf $resolved) -like 'oolong-workspace-install-tests-*') { Remove-Item -LiteralPath $resolved -Recurse -Force }
    }
}
