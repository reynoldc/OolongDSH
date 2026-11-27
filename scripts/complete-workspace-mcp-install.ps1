<#
.SYNOPSIS
    Offline, stopped-Desktop completion of the approved workspace-MCP-only install.
.DESCRIPTION
    Windows PowerShell 5.1+. Exit Desktop completely (including tray, renderer and
    host processes), stop all Node/DSH CLI/settings writers, then run manually.
    DO NOT reopen Desktop until this script finishes successfully. It never kills
    a process, starts Desktop, creates a binding, reads env secrets, or retries.
    Uses the existing bootstrap (including its own backup/verification and its
    documented failure handling), then the existing exact E disable-only tool.
    No wrapper rollback: installation/patch may already have changed on failure.
    Process snapshots are conservative guards, NOT an OS lock against reopening
    Desktop or a non-cooperating editor during the bootstrap or hash/rename race.
    npm_config_offline is scoped to bootstrap: missing cached dependencies fail;
    no network installer/PATH fallback is used. Backups can contain private config
    and secrets: keep them private; this script never prints/stores their contents.
.EXAMPLE
    powershell.exe -NoProfile -File .\scripts\complete-workspace-mcp-install.ps1 -WhatIf
.EXAMPLE
    powershell.exe -NoProfile -File .\scripts\complete-workspace-mcp-install.ps1
#>
[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = 'Medium')]
param(
    [ValidateSet('desktop')][string]$Profile = 'desktop',
    [string]$DesktopExecutable,
    [string]$LegacyCommand = 'E:\ProjectH_MS\Plugins\PHEditorPortal\Tools\StartPHEditorPortalMCP.bat',
    [string]$LegacyCwd = 'E:\ProjectH_MS'
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$repoRoot = Split-Path -Parent $PSScriptRoot
$package = '@local/dsh-workspace-mcp'
$utf8 = New-Object System.Text.UTF8Encoding($false, $true)

function Assert-NoLinkAncestor {
    param([string]$Path)
    $existing = $Path
    while (-not (Test-Path -LiteralPath $existing)) { $existing = Split-Path -Parent $existing }
    $item = Get-Item -LiteralPath $existing -Force
    while ($null -ne $item) {
        if (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw 'Refusing a reparse-point install/profile/backup path.'
        }
        if ($item -is [System.IO.DirectoryInfo]) { $item = $item.Parent } else { $item = $item.Directory }
    }
}
function Assert-DesktopStopped {
    param([string]$Phase)
    # Fail closed if enumeration fails. Never log CommandLine (can hold secrets).
    try { $processes = @(Get-CimInstance -ClassName Win32_Process -ErrorAction Stop) }
    catch { throw "Cannot inspect Desktop/Node/CLI processes before $Phase. No next phase was run." }
    $blocked = @()
    $desktopIds = @()
    $desktopName = [System.IO.Path]::GetFileName($DesktopExecutable)
    foreach ($process in $processes) {
        if ([int]$process.ProcessId -eq $PID) { continue }
        $name = [string]$process.Name
        $executable = [string]$process.ExecutablePath
        $command = [string]$process.CommandLine
        $sameDesktop = $false
        if ($executable) {
            try { $sameDesktop = [string]::Equals([System.IO.Path]::GetFullPath($executable), $DesktopExecutable, [StringComparison]::OrdinalIgnoreCase) }
            catch { throw "Cannot validate a process executable before $Phase." }
        }
        # Unknown path for the target executable name is suspicious, not evidence
        # that it belongs to some other install. All same-exe Electron types count.
        if ($sameDesktop -or ($name -ieq $desktopName -and -not $executable)) {
            $desktopIds += [int]$process.ProcessId
            $blocked += [int]$process.ProcessId
        }
        $nodeOrCli = $name -match '^(?i:node|nodejs|bun|deno|dsh|pnpm|npm|npx)(?:\.exe|\.cmd)?$'
        $cliCommand = $command -match '(?i)(?:^|[\s"\\/])(?:dsh(?:\.cmd|\.exe|\.mjs)?|pnpm(?:\.cmd|\.mjs)?|dsh-cli|dsh-host)(?:[\s"\\/]|$)'
        $profileWriter = $command -and $command.IndexOf($profileDir, [StringComparison]::OrdinalIgnoreCase) -ge 0
        if ($nodeOrCli -or $cliCommand -or $profileWriter) { $blocked += [int]$process.ProcessId }
    }
    # Include descendants even when a renderer/host has a different executable.
    do {
        $found = $false
        foreach ($process in $processes) {
            if ($desktopIds -contains [int]$process.ParentProcessId -and $desktopIds -notcontains [int]$process.ProcessId) {
                $desktopIds += [int]$process.ProcessId; $blocked += [int]$process.ProcessId; $found = $true
            }
        }
    } while ($found)
    if ($blocked.Count) {
        throw "Desktop or suspected Node/DSH CLI profile writer is running before $Phase (PID: $((@($blocked | Sort-Object -Unique)) -join ', ')). Exit it manually; nothing was killed. Do not reopen Desktop early."
    }
}
function Invoke-Electron {
    param([string[]]$Arguments, [string]$Action, [switch]$Json)
    $oldMode = [Environment]::GetEnvironmentVariable('ELECTRON_RUN_AS_NODE', 'Process')
    $oldPreference = $ErrorActionPreference
    $lines = New-Object 'System.Collections.Generic.List[string]'
    Push-Location -LiteralPath $repoRoot
    try {
        $env:ELECTRON_RUN_AS_NODE = '1'
        $ErrorActionPreference = 'Continue'
        $global:LASTEXITCODE = $null
        # Pipeline waits for GUI-subsystem Electron. Do not spawn detached or
        # interpret $? as its exit code; benign stderr is not a PS5.1 exception.
        & $DesktopExecutable @Arguments 2>&1 | ForEach-Object {
            if ($Json) { $lines.Add([string]$_) } else { Write-Host $_ }
        }
        $code = $global:LASTEXITCODE
        if ($null -eq $code -or $code -ne 0) {
            $rejection = ''
            if ($Json) {
                # Keep only the migration CLI's bounded code, never raw YAML,
                # settings, CommandLine, environment or exception text.
                try {
                    $failure = ($lines -join "`n") | ConvertFrom-Json -ErrorAction Stop
                    if ($failure.status -ceq 'rejected' -and $failure.code -cmatch '^[A-Z_]{1,64}$') { $rejection = " ($($failure.code))" }
                } catch { }
            }
            throw "$Action failed with exit code $code$rejection. No retry or wrapper rollback."
        }
        if ($Json) {
            try { return (($lines -join "`n") | ConvertFrom-Json -ErrorAction Stop) }
            catch { throw "$Action returned invalid JSON; no next phase was run." }
        }
    }
    finally {
        $ErrorActionPreference = $oldPreference
        [Environment]::SetEnvironmentVariable('ELECTRON_RUN_AS_NODE', $oldMode, 'Process')
        Pop-Location
    }
}
function Assert-MigrationStatus {
    param($Result, [string]$Mode, [string]$Legacy)
    if ($null -eq $Result -or $Result.mode -cne $Mode -or $Result.migration -cne 'disable-only' -or
        $Result.legacy -cne $Legacy -or $Result.binding -cne 'not-created-use-owner-rpc' -or
        $Result.connection -cne 'not-attempted' -or $Result.otherProfileFiles -cne 'preserved') {
        throw 'Migration result did not prove the requested exact disable-only state.'
    }
}

$configuredHome = $env:DSH_HOME
if ([string]::IsNullOrWhiteSpace($configuredHome)) { $configuredHome = Join-Path $HOME '.dsh' }
$dshHome = [System.IO.Path]::GetFullPath($configuredHome)
$profileDir = [System.IO.Path]::GetFullPath((Join-Path $dshHome 'profiles/desktop'))
if (-not (Test-Path -LiteralPath $profileDir -PathType Container)) { throw 'Existing desktop profile required; this script does not create one.' }
if ([string]::IsNullOrWhiteSpace($DesktopExecutable)) {
    if ([string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) { throw 'Supply -DesktopExecutable: LOCALAPPDATA is unavailable.' }
    $DesktopExecutable = Join-Path $env:LOCALAPPDATA 'Programs/DeepSeek Harness/DeepSeek Harness.exe'
}
$DesktopExecutable = [System.IO.Path]::GetFullPath($DesktopExecutable)
$dependencies = Join-Path $dshHome 'dsh-runtimes/dsh-primary-runtime/dependencies'
$node = Join-Path $dependencies 'node/bin/node.exe'
$pnpm = Join-Path $dependencies 'pnpm/bin/pnpm.mjs'
$bootstrap = Join-Path $repoRoot 'bootstrap.ps1'
$migration = Join-Path $PSScriptRoot 'migrate-workspace-mcp.mjs'
$diagnostic = Join-Path $PSScriptRoot 'diagnose-runtime.mjs'
$patch = Join-Path $profileDir 'cordis.patch.yml'
$backupRoot = Join-Path $profileDir 'oolong-backups'
$runtime = Join-Path (Split-Path -Parent $DesktopExecutable) 'resources/app.asar/dsh'
foreach ($required in @($DesktopExecutable, $node, $pnpm, $bootstrap, $migration, $diagnostic, $patch)) {
    if (-not (Test-Path -LiteralPath $required -PathType Leaf)) { throw "Required existing executable/script/profile file missing: $required" }
}
foreach ($protected in @($profileDir, $backupRoot, $patch, $DesktopExecutable, $node, $pnpm)) { Assert-NoLinkAncestor $protected }
# Fast shape validation without reading machine-local config. The real migrate
# tool still owns YAML parsing and exact, case-sensitive BAT/cwd/args matching.
if ($LegacyCwd -notmatch '^(?i:E):[\\/]' -or $LegacyCommand -match '[\x00-\x1f\x7f]' -or $LegacyCwd -match '[\x00-\x1f\x7f]') {
    throw 'Explicit legacy confirmation must be an E-shaped absolute BAT/cwd pair.'
}
$expectedCommand = [System.IO.Path]::Combine($LegacyCwd, 'Plugins\PHEditorPortal\Tools\StartPHEditorPortalMCP.bat')
if (-not [string]::Equals([System.IO.Path]::GetFullPath($LegacyCommand), [System.IO.Path]::GetFullPath($expectedCommand), [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Explicit legacy command must be the stable PHEditorPortal BAT under the confirmed E cwd.'
}
Assert-DesktopStopped 'preflight'
Write-Host 'Exit Desktop completely and keep it closed until SUCCESS. Close all other profile editors/writers too.' -ForegroundColor Yellow
Write-Host 'Only @local/dsh-workspace-mcp will be installed. No binding, connection, kill, retry, recovery or automatic app restart.'
if (-not $PSCmdlet.ShouldProcess($profileDir, 'Complete offline workspace-MCP-only bootstrap, exact E disable-only migration, and isolated verification')) { return }

$phase = 'legacy dry-run'
$bootstrapStarted = $false
$bootstrapCompleted = $false
$applyStarted = $false
$applyCompleted = $false
$migrationBackup = $null
$beforeHash = $null
$bootstrapBackups = @()
try {
    $baseArguments = @('--expose-internals', $migration, '--profile', $profileDir, '--runtime', $runtime,
        '--legacy-command', $LegacyCommand, '--legacy-cwd', $LegacyCwd)
    Assert-DesktopStopped $phase
    $initial = Invoke-Electron -Arguments ($baseArguments + '--dry-run') -Action 'Legacy read-only preflight' -Json
    if ($initial.legacy -cne 'exact-match' -and $initial.legacy -cne 'already-disabled') { throw 'Legacy row is not the confirmed exact E entry.' }
    Assert-MigrationStatus $initial 'dry-run' $initial.legacy
    $existingBackups = @()
    if (Test-Path -LiteralPath $backupRoot -PathType Container) { $existingBackups = @(Get-ChildItem -LiteralPath $backupRoot -Directory | ForEach-Object { $_.FullName }) }
    $phase = 'bootstrap'
    if (-not $PSCmdlet.ShouldProcess($profileDir, 'Run existing bootstrap with only @local/dsh-workspace-mcp and offline pnpm')) { throw 'Bootstrap declined; stopped without proceeding.' }
    Assert-DesktopStopped $phase
    $oldOffline = [Environment]::GetEnvironmentVariable('npm_config_offline', 'Process')
    $bootstrapStarted = $true
    try {
        $env:npm_config_offline = 'true'
        & $bootstrap -Profile desktop -DesktopExecutable $DesktopExecutable -SelectedBundles @($package) -Confirm:$false
    }
    finally { [Environment]::SetEnvironmentVariable('npm_config_offline', $oldOffline, 'Process') }
    $bootstrapCompleted = $true
    Assert-DesktopStopped 'after bootstrap'
    if (-not (Test-Path -LiteralPath $backupRoot -PathType Container)) { throw 'Bootstrap did not create its backup parent; migration was not run.' }
    Assert-NoLinkAncestor $backupRoot
    $bootstrapBackups = @(Get-ChildItem -LiteralPath $backupRoot -Directory | Where-Object { $existingBackups -notcontains $_.FullName } | ForEach-Object { $_.FullName })
    if ($bootstrapBackups.Count -ne 1) { throw 'Cannot identify exactly one new bootstrap backup; migration was not run.' }
    $phase = 'post-bootstrap legacy dry-run'
    $current = Invoke-Electron -Arguments ($baseArguments + '--dry-run') -Action 'Post-bootstrap legacy check' -Json
    Assert-MigrationStatus $current 'dry-run' $initial.legacy
    $beforeHash = (Get-FileHash -LiteralPath $patch -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($current.legacy -ceq 'exact-match') {
        $migrationBackup = Join-Path $backupRoot ('workspace-mcp-disable-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + [guid]::NewGuid().ToString('N'))
        if (Test-Path -LiteralPath $migrationBackup) { throw 'Unique migration backup already exists; no overwrite.' }
        $phase = 'migration prepare'
        if (-not $PSCmdlet.ShouldProcess($migrationBackup, 'Prepare a new private exact E disable-only backup')) { throw 'Prepare declined; installation may already be complete.' }
        Assert-DesktopStopped $phase
        Assert-NoLinkAncestor $migrationBackup
        $prepared = Invoke-Electron -Arguments ($baseArguments + @('--prepare', '--backup', $migrationBackup, '--allow-active-profile')) -Action 'Migration prepare' -Json
        Assert-MigrationStatus $prepared 'prepared' 'exact-match'
        # Hash the exact current patch and prepared original, never YAML/stringify.
        $savedHash = (Get-FileHash -LiteralPath (Join-Path $migrationBackup 'files/cordis.patch.yml') -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($savedHash -cne $beforeHash -or (Get-FileHash -LiteralPath $patch -Algorithm SHA256).Hash.ToLowerInvariant() -cne $beforeHash) { throw 'Patch before-hash drift after prepare; no apply.' }
        $phase = 'migration apply'
        if (-not $PSCmdlet.ShouldProcess($patch, 'Apply disabled:true only using the exact expected-before SHA256')) { throw 'Apply declined; installation may already be complete.' }
        Assert-DesktopStopped $phase
        $applyStarted = $true
        $applied = Invoke-Electron -Arguments ($baseArguments + @('--apply', '--backup', $migrationBackup, '--expected-before', $beforeHash, '--allow-active-profile')) -Action 'Migration apply' -Json
        Assert-MigrationStatus $applied 'applied' 'already-disabled'
        $applyCompleted = $true
    }
    $phase = 'final legacy dry-run'
    Assert-DesktopStopped $phase
    $final = Invoke-Electron -Arguments ($baseArguments + '--dry-run') -Action 'Final read-only legacy check' -Json
    Assert-MigrationStatus $final 'dry-run' 'already-disabled'
    $afterHash = (Get-FileHash -LiteralPath $patch -Algorithm SHA256).Hash.ToLowerInvariant()
    $phase = 'isolated installed activation'
    if (-not $PSCmdlet.ShouldProcess($profileDir, 'Diagnose installed workspace-MCP activation in a private temporary snapshot (not the GUI)')) { throw 'Diagnostic declined; installation/patch may already have changed.' }
    Assert-DesktopStopped $phase
    Invoke-Electron -Arguments @('--expose-internals', $diagnostic, $runtime, $profileDir, '--activate', ('--selected-packages=' + $package)) -Action 'Actual installed Electron activation diagnostic'
    if ((Get-FileHash -LiteralPath $patch -Algorithm SHA256).Hash.ToLowerInvariant() -cne $afterHash) { throw 'Patch changed during final activation check.' }
    # Success-only, allowlisted receipt: no YAML/settings/env values or captured
    # diagnostics. An already-disabled rerun uses the new bootstrap backup.
    $receiptDirectory = $bootstrapBackups[0]
    if ($migrationBackup) { $receiptDirectory = $migrationBackup }
    $receiptPath = Join-Path $receiptDirectory 'outcome.json'
    $phase = 'success receipt'
    if (-not $PSCmdlet.ShouldProcess($receiptPath, 'Write a success-only receipt with backup paths/hashes and GUI/live pending status')) { throw 'Receipt declined; installation/patch may already have changed.' }
    Assert-DesktopStopped $phase
    Assert-NoLinkAncestor $receiptDirectory
    if ((Get-FileHash -LiteralPath $patch -Algorithm SHA256).Hash.ToLowerInvariant() -cne $afterHash) { throw 'Patch changed before success receipt; no success was recorded.' }
    if (Test-Path -LiteralPath $receiptPath) { throw 'Outcome receipt already exists; refusing overwrite.' }
    $receipt = [ordered]@{
        version = 1; status = 'offline-complete-gui-live-pending'; package = $package; profileDir = $profileDir
        completedUtc = [DateTime]::UtcNow.ToString('o'); bootstrapBackups = @($bootstrapBackups); migrationBackup = $migrationBackup
        beforeHash = $beforeHash; afterHash = $afterHash; legacy = 'already-disabled'; binding = 'not-created'
        installedActivation = 'passed-private-snapshot'; gui = 'pending-manual-reopen'; liveIdentity = 'not-verified'
        recovery = 'manual-only-migration-backup-and-beforeHash; bootstrap-does-not-guarantee-package-tree-rollback'
    }
    $stream = New-Object System.IO.FileStream($receiptPath, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
    try { $bytes = $utf8.GetBytes((ConvertTo-Json -InputObject $receipt -Depth 6) + [Environment]::NewLine); $stream.Write($bytes, 0, $bytes.Length); $stream.Flush() }
    finally { $stream.Dispose() }
    Write-Host "SUCCESS (offline only). Receipt: $receiptPath" -ForegroundColor Green
    Write-Host 'Now manually reopen Desktop. Original GUI/owner settings and live D/E project identity still require acceptance; no binding was created.' -ForegroundColor Yellow
}
catch {
    Write-Warning "Stopped in phase: $phase. Bootstrap attempted/completed: $bootstrapStarted/$bootstrapCompleted; patch apply attempted/completed: $applyStarted/$applyCompleted."
    Write-Warning 'Installation may already be complete and patch may already have changed. Keep Desktop closed and inspect backup paths. No wrapper retry, rollback, recovery or app restart was performed.'
    if ($bootstrapStarted -and $bootstrapBackups.Count -eq 0) { Write-Warning "Inspect bootstrap backup/artifact roots: $backupRoot ; $(Join-Path $profileDir 'oolong-artifacts')" }
    foreach ($path in $bootstrapBackups) { Write-Warning "Bootstrap backup: $path" }
    if ($migrationBackup) { Write-Warning "Migration backup: $migrationBackup" }
    if ($beforeHash) { Write-Warning "Expected-before SHA256: $beforeHash" }
    throw
}
