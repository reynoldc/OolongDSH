<#
.SYNOPSIS
    Safely install the catalogued OolongDSH bundles into one existing DSH profile.
.DESCRIPTION
    Requires Windows PowerShell 5.1 or newer, the desktop Electron executable,
    and the primary runtime's bundled Node and pnpm (never Corepack/PATH).
    Performs real runtime activation against an isolated source snapshot before
    changing the profile, packs fresh tarballs, adds only the catalogued packages,
    then verifies activation of the installed packages. User patches are never
    replaced. Backups preserve manifests, patches, locks and pnpm metadata;
    restoring them does NOT guarantee rollback of the installed packages tree.
.PARAMETER Refresh
    Retained for compatibility. Every install already packs fresh, uniquely
    located artifacts; this switch never deletes node_modules or lockfiles.
.PARAMETER DesktopExecutable
    Installed Electron executable. Defaults to the per-user desktop install.
.PARAMETER Pnpm
    Compatibility override; must identify the primary runtime's pnpm/bin/pnpm.mjs.
.PARAMETER NoInstall
    Retained but rejected: writing an uninstalled manifest is not safe.
.PARAMETER NoVerify
    Retained but rejected: real runtime verification is mandatory.
.EXAMPLE
    .\bootstrap.ps1 -Profile desktop -WhatIf
#>
[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = 'Medium')]
param(
    [string]$Profile = 'desktop',
    [string]$DesktopExecutable,
    [string]$Pnpm,
    # Optional subset of catalog package names; omitted installs the catalog.
    # Preserve every dependency and bundle outside this explicit update set.
    [Alias('BundleNames')]
    [string[]]$SelectedBundles,
    [switch]$NoInstall,
    [switch]$Refresh,
    [switch]$NoVerify
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$repoRoot = $PSScriptRoot
$utf8 = New-Object System.Text.UTF8Encoding($false, $true)
$bundleCatalogPath = Join-Path $repoRoot 'scripts/bundles.json'
if (-not (Test-Path -LiteralPath $bundleCatalogPath -PathType Leaf)) { throw "Missing bundle catalog: $bundleCatalogPath" }
$catalogText = [System.IO.File]::ReadAllText($bundleCatalogPath, $utf8).TrimStart([char]0xfeff).Trim()
if (-not ($catalogText.StartsWith('[') -and $catalogText.EndsWith(']'))) { throw 'Bundle catalog must be a non-empty JSON array.' }
$catalog = ConvertFrom-Json -InputObject $catalogText
$bundles = @($catalog)
if ($null -eq $catalog -or $bundles.Count -eq 0) { throw 'Bundle catalog must be a non-empty JSON array.' }
$bundleNames = @()
$bundlePaths = @()
foreach ($bundle in $bundles) {
    if ($null -eq $bundle -or $null -eq $bundle.PSObject.Properties['name'] -or $null -eq $bundle.PSObject.Properties['path'] -or
        $bundle.name -isnot [string] -or $bundle.path -isnot [string] -or
        $bundle.name -cnotmatch '^@local/dsh-[a-z0-9][a-z0-9-]*$' -or $bundle.path -cnotmatch '^bundles/[a-z0-9][a-z0-9-]*$') {
        throw 'Every bundle catalog entry must have a local package name and a repository-relative bundles path.'
    }
    if ($bundleNames -contains $bundle.name -or $bundlePaths -contains $bundle.path) { throw 'Bundle catalog names and paths must be unique.' }
    $bundleNames += $bundle.name
    $bundlePaths += $bundle.path
}
if ($null -ne $SelectedBundles) {
    if ($SelectedBundles.Count -eq 0 -or @($SelectedBundles | Select-Object -Unique).Count -ne $SelectedBundles.Count) {
        throw '-BundleNames must be a non-empty list of unique catalog package names.'
    }
    foreach ($requested in $SelectedBundles) {
        if ($bundleNames -cnotcontains $requested) { throw "Unknown selected bundle: $requested" }
    }
    $bundles = @($bundles | Where-Object { $SelectedBundles -ccontains $_.name })
    $bundleNames = @($bundles | ForEach-Object { $_.name })
    $bundlePaths = @($bundles | ForEach-Object { $_.path })
}
$profileFiles = @(
    'package.json', 'cordis.patch.yml', 'cordis.yml', 'workspace-mcp.settings.json', 'pnpm-lock.yaml',
    'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock',
    '.pnpm-workspace-state-v1.json', '.pnpm-workspace-state.json',
    'node_modules/.modules.yaml', 'node_modules/.pnpm-workspace-state-v1.json',
    'node_modules/.pnpm-workspace-state.json', 'node_modules/.pnpm/lock.yaml'
)

function Assert-ProfileName {
    param([string]$Name)
    if ([string]::IsNullOrWhiteSpace($Name) -or $Name -in @('.', '..', 'node_modules') -or
        $Name -match '[\x00-\x1f\\/:*?"<>|]' -or $Name -match '^[ .]|[ .]$' -or
        $Name -match '^(?i:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)') {
        throw "Invalid profile name: '$Name'. Use one non-reserved directory name, not a path."
    }
}

function Assert-NoReparseAncestor {
    param([string]$Path)
    $item = Get-Item -LiteralPath $Path -Force
    while ($null -ne $item) {
        if (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw "Refusing a reparse-point profile path: $($item.FullName)"
        }
        if ($item -is [System.IO.DirectoryInfo]) { $item = $item.Parent }
        else { $item = $item.Directory }
    }
}

function Invoke-Native {
    param([string]$Executable, [string[]]$Arguments, [string]$Directory, [string]$Action)
    Push-Location -LiteralPath $Directory
    $oldPreference = $ErrorActionPreference
    try {
        # A pipeline is required to wait for a GUI-subsystem Electron executable.
        # PS5.1 otherwise throws NativeCommandError on benign native stderr.
        $ErrorActionPreference = 'Continue'
        $global:LASTEXITCODE = $null
        & $Executable @Arguments 2>&1 | ForEach-Object { Write-Host $_ }
        $exitCode = $global:LASTEXITCODE
        if ($null -eq $exitCode -or $exitCode -ne 0) { throw "$Action failed with exit code $exitCode." }
    }
    finally { $ErrorActionPreference = $oldPreference; Pop-Location }
}

function Invoke-RuntimeDiagnostic {
    param([switch]$Source)
    $oldElectronMode = [Environment]::GetEnvironmentVariable('ELECTRON_RUN_AS_NODE', 'Process')
    try {
        $env:ELECTRON_RUN_AS_NODE = '1'
        $arguments = @('--expose-internals', $diagnosticPath, $runtimeDir, $profileDir, '--activate')
        if ($null -ne $SelectedBundles) { $arguments += ('--selected-packages=' + ($bundleNames -join ',')) }
        if ($Source) {
            $arguments += '--source'
            if ($null -ne $SelectedBundles) { $arguments += ('--source-packages=' + ($bundleNames -join ',')) }
        }
        Invoke-Native -Executable $DesktopExecutable -Arguments $arguments -Directory $repoRoot -Action 'Real Electron runtime activation diagnostic'
    }
    finally {
        [Environment]::SetEnvironmentVariable('ELECTRON_RUN_AS_NODE', $oldElectronMode, 'Process')
    }
}

function Backup-ProfileFiles {
    param([string]$Destination)
    New-Item -ItemType Directory -Path $Destination | Out-Null
    $snapshots = @()
    foreach ($relative in $profileFiles) {
        $source = Join-Path $profileDir $relative
        $copy = Join-Path $Destination $relative
        $exists = Test-Path -LiteralPath $source -PathType Leaf
        if ((Test-Path -LiteralPath $source) -and -not $exists) {
            throw "Expected a regular profile file: $source"
        }
        if ($exists) {
            New-Item -ItemType Directory -Path (Split-Path -Parent $copy) -Force | Out-Null
            Copy-Item -LiteralPath $source -Destination $copy
        }
        $snapshots += @{ Relative = $relative; Existed = $exists; Source = $source; Backup = $copy }
    }
    $snapshots | ConvertTo-Json -Depth 8 | ForEach-Object {
        [System.IO.File]::WriteAllText((Join-Path $Destination 'snapshot.json'), $_ + [Environment]::NewLine, $utf8)
    }
    return $snapshots
}

function Restore-ProfileFiles {
    param([object[]]$Snapshots)
    $errors = @()
    foreach ($snapshot in $Snapshots) {
        try {
            if ($snapshot.Existed) {
                New-Item -ItemType Directory -Path (Split-Path -Parent $snapshot.Source) -Force | Out-Null
                Copy-Item -LiteralPath $snapshot.Backup -Destination $snapshot.Source -Force
            }
            elseif (Test-Path -LiteralPath $snapshot.Source) {
                # Only these exact, previously recorded file paths may be removed.
                $resolved = [System.IO.Path]::GetFullPath($snapshot.Source)
                $expected = [System.IO.Path]::GetFullPath((Join-Path $profileDir $snapshot.Relative))
                if ($resolved -ne $expected -or -not (Test-Path -LiteralPath $resolved -PathType Leaf)) {
                    throw "Refusing rollback deletion of unexpected path: $resolved"
                }
                Remove-Item -LiteralPath $resolved -Force
            }
        }
        catch { $errors += $_.Exception.Message }
    }
    if ($errors.Count -gt 0) { Write-Warning ('Some profile files could not be restored: ' + ($errors -join '; ')) }
    else { Write-Warning 'Restored manifest, user patch, locks and recorded metadata (including original absence).' }
    Write-Warning 'The installed packages tree is NOT guaranteed to have rolled back. Keep the backup and artifacts; fix the failure and rerun, or recover packages separately.'
}

Assert-ProfileName $Profile
if ($NoInstall) { throw '-NoInstall is no longer safe: no manifest is written without installing and verifying the packages. Use -WhatIf.' }
if ($NoVerify) { throw '-NoVerify cannot bypass the mandatory real runtime activation preflight and verification.' }
$configuredHome = $env:DSH_HOME
if ([string]::IsNullOrWhiteSpace($configuredHome)) { $configuredHome = Join-Path $HOME '.dsh' }
$dshHome = [System.IO.Path]::GetFullPath($configuredHome)
$profilesDir = [System.IO.Path]::GetFullPath((Join-Path $dshHome 'profiles'))
$profileDir = [System.IO.Path]::GetFullPath((Join-Path $profilesDir $Profile))
if (-not [string]::Equals((Split-Path -Parent $profileDir), $profilesDir, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'The canonical target must be an immediate child of the profiles directory.'
}
if (-not (Test-Path -LiteralPath $profileDir -PathType Container)) {
    throw "Profile directory not found: $profileDir. Launch DSH once to create this profile."
}
Assert-NoReparseAncestor $profileDir
# Existing protected entries (including their nearest existing ancestor) must
# not redirect backup, tarball, manifest or rollback writes outside this profile.
foreach ($relative in (@('oolong-backups', 'oolong-artifacts') + $profileFiles)) {
    $entry = Join-Path $profileDir $relative
    while (-not (Test-Path -LiteralPath $entry)) { $entry = Split-Path -Parent $entry }
    Assert-NoReparseAncestor $entry
}
$manifestPath = Join-Path $profileDir 'package.json'
$dependenciesDir = Join-Path $dshHome 'dsh-runtimes/dsh-primary-runtime/dependencies'
$nodePath = Join-Path $dependenciesDir 'node/bin/node.exe'
$pnpmPath = Join-Path $dependenciesDir 'pnpm/bin/pnpm.mjs'
if ([string]::IsNullOrWhiteSpace($DesktopExecutable)) {
    if ([string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) { throw 'Set -DesktopExecutable: LOCALAPPDATA is unavailable.' }
    $DesktopExecutable = Join-Path $env:LOCALAPPDATA 'Programs/DeepSeek Harness/DeepSeek Harness.exe'
}
$DesktopExecutable = [System.IO.Path]::GetFullPath($DesktopExecutable)
foreach ($required in @($DesktopExecutable, $nodePath, $pnpmPath)) {
    if (-not (Test-Path -LiteralPath $required -PathType Leaf)) { throw "Required desktop/runtime executable or script is missing: $required. No profile manifest was written." }
}
if ($Pnpm -and -not [string]::Equals([System.IO.Path]::GetFullPath($Pnpm), [System.IO.Path]::GetFullPath($pnpmPath), [StringComparison]::OrdinalIgnoreCase)) {
    throw '-Pnpm must be the primary runtime bundled pnpm/bin/pnpm.mjs; Corepack, PATH shims and other installers are not supported.'
}
# Ordinary PowerShell cannot inspect paths inside app.asar. Electron validates it.
$runtimeDir = Join-Path (Split-Path -Parent $DesktopExecutable) 'resources/app.asar/dsh'
$diagnosticPath = Join-Path $repoRoot 'scripts/diagnose-runtime.mjs'
if (-not (Test-Path -LiteralPath $diagnosticPath -PathType Leaf)) { throw "Missing real runtime diagnostic: $diagnosticPath" }
foreach ($relative in $bundlePaths) {
    if (-not (Test-Path -LiteralPath (Join-Path $repoRoot $relative) -PathType Container)) { throw "Missing source bundle: $relative" }
}

Write-Host 'OolongDSH safe bootstrap' -ForegroundColor Cyan
Write-Host "  profile : $profileDir"
Write-Host "  desktop : $DesktopExecutable"
Write-Host "  pnpm    : $nodePath $pnpmPath"
if ($Refresh) { Write-Host '  Refresh : fresh tarballs are always used; no package tree or lockfile deletion.' }
# ShouldProcess must be at script scope, not a non-advanced helper's $PSCmdlet.
# Nothing that writes (including diagnostic temp files or installers) runs above.
if (-not $PSCmdlet.ShouldProcess($profileDir, "Verify source activation, back up profile files, pack/add $($bundles.Count) fresh tarballs, and verify installed runtime activation")) { return }

$runId = (Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + [guid]::NewGuid().ToString('N')
$tempDir = Join-Path ([System.IO.Path]::GetTempPath()) ('oolong-bootstrap-' + $runId)
$artifactDir = Join-Path $profileDir ('oolong-artifacts/' + $runId)
$backupDir = Join-Path $profileDir ('oolong-backups/' + $runId)
$snapshots = @()
$mutationStarted = $false
try {
    # Build only selected client packages. Unselected, dirty parallel sources
    # must neither be regenerated nor packed by a narrow update.
    $clientBuilders = @(
        @{ Name = '@local/dsh-search-index'; Script = 'scripts/build-search-client.mjs'; Action = 'Build search-index settings client' },
        @{ Name = '@local/dsh-workspace-mcp'; Script = 'scripts/build-workspace-mcp-client.mjs'; Action = 'Build workspace MCP settings client' }
    )
    foreach ($builder in $clientBuilders) {
        if ($bundleNames -cnotcontains $builder.Name) { continue }
        $clientBuilder = Join-Path $repoRoot $builder.Script
        if (-not (Test-Path -LiteralPath $clientBuilder -PathType Leaf)) { throw "Missing selected client builder: $($builder.Script)" }
        Invoke-Native -Executable $nodePath -Arguments @($clientBuilder) -Directory $repoRoot -Action $builder.Action
    }
    # This preflight invokes the genuine Electron loader and bundle activation using
    # a disposable SOURCE profile; failure/conflicting user preset stops here.
    Invoke-RuntimeDiagnostic -Source
    New-Item -ItemType Directory -Path $tempDir | Out-Null
    # Filter a temporary catalog for manifest helpers; never rewrite the shared
    # catalog or consume unfinished source packages from parallel work.
    if ($null -ne $SelectedBundles) {
        $bundleCatalogPath = Join-Path $tempDir 'selected-bundles.json'
        [System.IO.File]::WriteAllText($bundleCatalogPath, (ConvertTo-Json -InputObject @($bundles) -Depth 10), $utf8)
    }
    $helperPath = Join-Path $tempDir 'manifest-helper.cjs'
    # Native JSON avoids PowerShell 5.1's empty/single/nested-array enumeration
    # and preserves all unknown fields, Unicode, nulls, and property ordering.
    $helperSource = @'
'use strict';
const fs = require('fs');
const path = require('path');
const {isDeepStrictEqual} = require('util');
const [command, input, output, profile, catalog, ...tarballs] = process.argv.slice(2);
const object = (value, label) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(label + ' must be a JSON object');
  return value;
};
const read = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const bundles = read(catalog);
if (!Array.isArray(bundles) || !bundles.length || bundles.some(bundle =>
    !bundle || typeof bundle.name !== 'string' || !/^@local\/dsh-[a-z0-9][a-z0-9-]*$/.test(bundle.name) ||
    typeof bundle.path !== 'string' || !/^bundles\/[a-z0-9][a-z0-9-]*$/.test(bundle.path)) ||
    new Set(bundles.map(bundle => bundle.name)).size !== bundles.length ||
    new Set(bundles.map(bundle => bundle.path)).size !== bundles.length) throw new Error('Invalid bundle catalog');
const names = bundles.map(bundle => bundle.name);
if (command === 'prepare') {
  const doc = fs.existsSync(input) ? read(input) : {name: 'dsh-profile-' + profile, private: true};
  object(doc, 'package.json');
  if (doc.dependencies === undefined) doc.dependencies = {};
  object(doc.dependencies, 'dependencies');
  if (doc.dsh === undefined) doc.dsh = {};
  object(doc.dsh, 'dsh');
  if (doc.dsh.profile === undefined) doc.dsh.profile = {};
  object(doc.dsh.profile, 'dsh.profile');
  if (doc.dsh.profile.bundles === undefined) doc.dsh.profile.bundles = [];
  const selected = doc.dsh.profile.bundles;
  if (!Array.isArray(selected) || selected.some(x => typeof x !== 'string')) throw new Error('dsh.profile.bundles must be a string array');
  for (const name of names) if (!selected.includes(name)) selected.push(name);
  fs.writeFileSync(output, JSON.stringify(doc, null, 2) + '\n', 'utf8');
} else if (command === 'check') {
  if (tarballs.length !== names.length) throw new Error('Expected one tarball per catalogued bundle');
  const expected = read(input), actual = read(output);
  function preserve(a, b, parts = []) {
    const key = parts.join('.');
    if (parts.length === 2 && parts[0] === 'dependencies' && names.includes(parts[1])) return;
    if (Array.isArray(a) || !a || typeof a !== 'object') {
      if (!isDeepStrictEqual(a, b)) throw new Error('Installer changed preserved field: ' + key);
      return;
    }
    object(b, key || 'package.json');
    for (const k of Object.keys(a)) {
      if (!Object.prototype.hasOwnProperty.call(b, k)) throw new Error('Installer removed preserved field: ' + [...parts, k].join('.'));
      preserve(a[k], b[k], [...parts, k]);
    }
  }
  preserve(expected, actual);
  const dir = path.dirname(output);
  for (let i = 0; i < names.length; ++i) {
    const spec = actual.dependencies[names[i]];
    if (typeof spec !== 'string' || !spec.startsWith('file:') ||
        path.resolve(dir, spec.slice(5)) !== path.resolve(tarballs[i])) {
      throw new Error('Expected fresh packed tarball dependency for ' + names[i] + ', got ' + spec);
    }
  }
} else throw new Error('Unknown helper command');
'@
    [System.IO.File]::WriteAllText($helperPath, $helperSource, $utf8)
    $stagedManifest = Join-Path $tempDir 'package.json'
    Invoke-Native -Executable $nodePath -Arguments @($helperPath, 'prepare', $manifestPath, $stagedManifest, $Profile, $bundleCatalogPath) -Directory $repoRoot -Action 'UTF-8 manifest validation and bundle selection'
    # All validation and the real source activation succeeded before backup or
    # artifacts are created in the target profile.
    $snapshots = @(Backup-ProfileFiles -Destination $backupDir)
    Write-Host "  backup  : $backupDir"
    New-Item -ItemType Directory -Path $artifactDir | Out-Null
    $tarballs = @()
    foreach ($relative in $bundlePaths) {
        $before = @(Get-ChildItem -LiteralPath $artifactDir -Filter '*.tgz' -File | ForEach-Object { $_.FullName })
        Invoke-Native -Executable $nodePath -Arguments @($pnpmPath, 'pack', '--pack-destination', $artifactDir) -Directory (Join-Path $repoRoot $relative) -Action "pnpm pack $relative"
        $created = @(Get-ChildItem -LiteralPath $artifactDir -Filter '*.tgz' -File | Where-Object { $before -notcontains $_.FullName })
        if ($created.Count -ne 1) { throw "pnpm pack must create exactly one fresh tarball for $relative (got $($created.Count))." }
        $tarballs += $created[0].FullName
    }
    $mutationStarted = $true
    Copy-Item -LiteralPath $stagedManifest -Destination $manifestPath -Force
    Invoke-Native -Executable $nodePath -Arguments (@($pnpmPath, 'add', '--save-prod', '--ignore-scripts') + $tarballs) -Directory $profileDir -Action "pnpm add $($bundles.Count) packed bundles"
    Invoke-Native -Executable $nodePath -Arguments (@($helperPath, 'check', $stagedManifest, $manifestPath, $Profile, $bundleCatalogPath) + $tarballs) -Directory $repoRoot -Action 'Manifest preservation and fresh dependency verification'
    Invoke-RuntimeDiagnostic
    # Detect external changes to user patch/config or owner MCP settings; never
    # silently accept an installation that overwrites these machine-local bytes.
    foreach ($snapshot in $snapshots | Where-Object { $_.Relative -in @('cordis.patch.yml', 'cordis.yml', 'workspace-mcp.settings.json') }) {
        $exists = Test-Path -LiteralPath $snapshot.Source -PathType Leaf
        if ($exists -ne $snapshot.Existed -or ($exists -and
            (Get-FileHash -LiteralPath $snapshot.Source -Algorithm SHA256).Hash -ne
            (Get-FileHash -LiteralPath $snapshot.Backup -Algorithm SHA256).Hash)) {
            throw "User profile patch/config was changed by an external operation: $($snapshot.Relative)"
        }
    }
    Write-Host 'Verified: selected source preflight AND actual installed bundle activation checks passed.' -ForegroundColor Green
    Write-Host 'Restart DeepSeek Harness to apply these packages to the existing GUI. A hot reload is not sufficient.' -ForegroundColor Cyan
    Write-Host "Backup: $backupDir"
    Write-Host "Artifacts: $artifactDir"
}
catch {
    if ($mutationStarted -and $snapshots.Count -gt 0) { Restore-ProfileFiles -Snapshots $snapshots }
    throw
}
finally {
    if (Test-Path -LiteralPath $tempDir -PathType Container) {
        # Validate the exact temp workspace before recursive deletion. Never
        # remove profile node_modules, @local, .pnpm, locks or packed artifacts.
        $resolvedTemp = [System.IO.Path]::GetFullPath($tempDir)
        $expectedTemp = [System.IO.Path]::GetFullPath((Join-Path ([System.IO.Path]::GetTempPath()) ('oolong-bootstrap-' + $runId)))
        if ($resolvedTemp -eq $expectedTemp -and (Split-Path -Leaf $resolvedTemp) -eq ('oolong-bootstrap-' + $runId)) {
            Remove-Item -LiteralPath $resolvedTemp -Recurse -Force
        }
    }
}
