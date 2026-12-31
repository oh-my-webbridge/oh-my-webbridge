param([Parameter(Mandatory = $true)][string]$Root)

Set-StrictMode -Version 3.0
$ErrorActionPreference = "Stop"
# Link targets must be absolute even when the test root is relative.
if (-not [IO.Path]::IsPathRooted($Root)) { $Root = Join-Path (Get-Location).Path $Root }
New-Item -ItemType Directory -Path $Root | Out-Null

# Current releases use install-skill --auto. Exercise the older installer
# path directly without changing the Windows user's profile or Path.
$installer = (Resolve-Path -LiteralPath "docs/public/install.ps1").Path
$tokens = $null
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($installer, [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw $errors }
foreach ($name in @("Ok", "Warn", "Resolve-SkillTarget", "Resolve-SkillLocation", "Remove-LegacyCodexSkill")) {
  $definition = $ast.Find({
    param($node)
    $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $name
  }, $true)
  . ([scriptblock]::Create($definition.Extent.Text))
}

$linkType = if ($env:OS -eq "Windows_NT") { "Junction" } else { "SymbolicLink" }
foreach ($case in @("copy", "dot-segment", "independent", "chain", "profile", "notes", "folder", "alias-home", "linked-home", "edited-guide", "shared-edit")) {
  $homeDir = Join-Path $Root $case
  $skills = Join-Path $homeDir ".codex/skills"
  $legacy = Join-Path $skills "oh-my-webbridge"
  $agents = Join-Path $homeDir ".agents/skills"
  $canonical = Join-Path $agents "oh-my-webbridge"
  $client = Join-Path $homeDir ".cursor/skills"
  $codexDirs = @($skills)
  New-Item -ItemType Directory -Path $skills -Force | Out-Null
  New-Item -ItemType Directory -Path (Join-Path $canonical "references") -Force | Out-Null
  Set-Content -LiteralPath (Join-Path $canonical "SKILL.md") -Value "name: oh-my-webbridge"
  Set-Content -LiteralPath (Join-Path $canonical "references/cli.mdx") -Value "cli"
  if ($case -in @("independent", "chain")) {
    New-Item -ItemType $linkType -Path $legacy -Target $canonical | Out-Null
    New-Item -ItemType Directory -Path $client -Force | Out-Null
    $target = if ($case -eq "chain") { $legacy } else { $canonical }
    New-Item -ItemType $linkType -Path (Join-Path $client "oh-my-webbridge") -Target $target | Out-Null
  } else {
    Copy-Item -LiteralPath $canonical -Destination $legacy -Recurse
  }
  if ($case -eq "profile") {
    New-Item -ItemType $linkType -Path (Join-Path $homeDir ".cursor") -Target (Join-Path $homeDir ".codex") | Out-Null
  }
  if ($case -eq "shared-edit") {
    $via = Join-Path $homeDir "shared"
    New-Item -ItemType Directory -Path $client -Force | Out-Null
    New-Item -ItemType $linkType -Path $via -Target $legacy | Out-Null
    New-Item -ItemType $linkType -Path (Join-Path $client "oh-my-webbridge") -Target $via | Out-Null
    Add-Content -LiteralPath (Join-Path $legacy "SKILL.md") -Value "Local changes"
  }
  if ($case -in @("profile", "shared-edit")) {
    $destination = Resolve-SkillLocation (Join-Path $client "oh-my-webbridge") -FollowFinal
    if ($destination -ne (Resolve-SkillLocation $legacy)) { throw "Missed shared refresh path for $case" }
  }
  if ($case -in @("alias-home", "linked-home", "edited-guide")) {
    $custom = Join-Path $homeDir "custom"
    $customSkills = Join-Path $custom "skills"
    $codexDirs += $customSkills
    if ($case -ne "linked-home") {
      New-Item -ItemType $linkType -Path $custom -Target (Join-Path $homeDir ".codex") | Out-Null
    } else {
      New-Item -ItemType Directory -Path $customSkills -Force | Out-Null
      New-Item -ItemType $linkType -Path (Join-Path $customSkills "oh-my-webbridge") -Target $legacy | Out-Null
    }
  }
  if ($case -eq "edited-guide") {
    Add-Content -LiteralPath (Join-Path $legacy "SKILL.md") -Value "Local changes"
  }
  if ($case -eq "notes") {
    Set-Content -LiteralPath (Join-Path $legacy "references/notes.mdx") -Value "local"
    Set-Content -LiteralPath (Join-Path $canonical "references/notes.mdx") -Value "other"
  }
  if ($case -eq "folder") {
    foreach ($path in @($canonical, $legacy)) {
      New-Item -ItemType Directory -Path (Join-Path $path "personal") | Out-Null
    }
  }
  if ($case -eq "dot-segment") { $skills = "$skills/." }
  $removed = Remove-LegacyCodexSkill $skills $canonical @($agents, $client) $codexDirs
  $expected = $case -in @("copy", "dot-segment", "independent", "alias-home")
  if ($removed -ne $expected -or (Test-Path -LiteralPath $legacy) -eq $expected) {
    throw "Unexpected legacy skill cleanup for $case"
  }
  if (-not (Test-Path -LiteralPath (Join-Path $canonical "SKILL.md"))) { throw "Missing canonical guide for $case" }
  if ($case -in @("chain", "profile", "independent") -and
      -not (Test-Path -LiteralPath (Join-Path $client "oh-my-webbridge/SKILL.md"))) {
    throw "Broken client link for $case"
  }
}
